import { afterEach, expect, it, vi } from 'vitest';
import { ConfigRepository } from '../server/config';
import { ReadError, ReadPorts } from '../server/read-ports';
import { mkdir, writeFile, chmod, readFile } from 'node:fs/promises';
import * as filesystem from 'node:fs/promises';
import { join } from 'node:path';
vi.mock('node:fs/promises', { spy: true });
import { readFleet } from '../server/fleet';
import { deploymentsConfig, fleetRead } from '../shared/fleet';
import { fixture } from './helpers/fixtures';
import { statusDocument } from './helpers/status';
import { OrbiCli } from '../server/orbi-cli';
import { StatusReader } from '../server/status';

import contribute from '../index.server';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { deploymentsList } from '../shared/common';
const cleanups: (() => unknown)[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllEnvs(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const statusPort = (repository: ConfigRepository, text = JSON.stringify(statusDocument())) =>
  new StatusReader(repository, new OrbiCli(repository, async () => text), () => new Date());
const timer = 'LoadState=loaded\nActiveState=active\nSubState=waiting\nUnitFileState=enabled\nLastTriggerUSec=Sat 2026-11-14 22:00:00 UTC\nNextElapseUSecRealtime=Sat 2026-11-14 22:30:00 UTC\n';
const idle = 'LoadState=loaded\nActiveState=inactive\nSubState=dead\nUnitFileState=static\nResult=success\nExecMainCode=1\nExecMainStatus=0\n';
it('independent_sources_and_oneshot_state', async () => {
  const f = await fixture(); cleanups.push(f.cleanup);
  const second = await fixture(); cleanups.push(second.cleanup);
  await writeFile(second.configPath, second.toml.replace('Example/project', 'Other/repo'));
  await f.save([f.entry, { ...second.entry, id: 'inaccessible', label: 'Inaccessible', repo: 'Other/repo' }]);
  const repository = await ConfigRepository.load(f.authorization);
  expect(repository.catalog().entries.map(e => e.status)).toEqual(['available', 'available']);
  const ports = {
    clock: () => new Date('2026-11-14T23:00:00Z'),
    status: statusPort(repository),
    process: vi.fn(async (id, op) => {
      if (id === 'inaccessible') throw new ReadError('process_failed');
      if (op.slot === 2 && op.unit === 'timer') throw new ReadError('process_failed');
      return op.unit === 'timer' ? timer : idle;
    }),
  };
  const result = fleetRead.output.parse(await readFleet(repository, ports, { deploymentId: 'demo' }));
  expect(result.state).toBe('partial');
  expect(result.data?.units[0]).toMatchObject({ id: 'orbi-demo@1.timer', activeState: 'active', subState: 'waiting' });
  expect(result.data?.units[1]).toMatchObject({ id: 'orbi-demo@1.service', activeState: 'inactive', result: 'success' });
  expect(result.data?.units[2]).toMatchObject({ id: 'orbi-demo@2.timer', activeState: null });
  expect(result.problems).toEqual([{ source: 'systemd', code: 'process_failed' }]);
  expect(result.data?.status).toMatchObject({ active: [{ number: 162 }], ready: { number: 163 }, result: { number: 161 } });
  expect(JSON.stringify(result)).not.toMatch(/pid|912345/);
  const inaccessible = fleetRead.output.parse(await readFleet(repository, ports, { deploymentId: 'inaccessible' }));
  expect(inaccessible).toMatchObject({ state: 'unavailable', data: { configuredCapacity: 2, status: null } });
  expect(inaccessible.problems).toEqual([{ source: 'systemd', code: 'process_failed' }, { source: 'orbi', code: 'invalid_response' }]);
  expect(result.data?.units[1].result).toBe('success');
});

it.each(['release', 'installed'] as const)('validates %s status and keeps failures separate from unit state', async profile => {
  const f = await fixture(profile); cleanups.push(f.cleanup);
  const repository = await ConfigRepository.load(f.authorization);
  const unsafe = statusDocument();
  unsafe.repositories[0].active[0].observations[0].target = '/SECRET';
  for (const content of [JSON.stringify(unsafe), 'null', '{bad', '{}', JSON.stringify({ ...statusDocument(), slots: [{}] }), JSON.stringify(statusDocument('Other/repo'))]) {
    const ports = {
      clock: () => new Date('2026-11-14T23:00:00Z'),
      status: statusPort(repository, content),
      process: vi.fn(async (_id, op) => op.slot === 1 ? (op.unit === 'timer' ? timer : 'LoadState=loaded\nActiveState=failed\nSubState=failed\nResult=exit-code\n') : 'LoadState=not-found\nActiveState=inactive\nSubState=dead\nEnvironment=SECRET\n'),
    };
    const result = await readFleet(repository, ports, { deploymentId: 'demo' });
    expect(result).toMatchObject({ state: 'partial', data: { status: null } });
    expect(result.data?.units[1]).toMatchObject({ activeState: 'failed', result: 'exit-code' });
    expect(result.data?.units[2]).toMatchObject({ loadState: 'not-found', problems: [{ source: 'systemd', code: 'read_failed' }] });
    expect(result.problems).toContainEqual({ source: 'orbi', code: 'invalid_response' });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  }
  const ports = { clock: () => new Date(), process: vi.fn(async () => 'Id=unrelated.service\nActiveState=SECRET\n'), status: statusPort(repository, 'null') };
  const unavailable = await readFleet(repository, ports, { deploymentId: 'demo' });
  expect(unavailable).toMatchObject({ state: 'unavailable', lastSuccessfulAt: null, data: { status: null } });
  expect(unavailable.data?.units.every(u => u.activeState === null)).toBe(true);
  await expect(readFleet(repository, ports, { deploymentId: 'unauthorized' })).rejects.toThrow('deployment_unavailable');
  expect(ports.process).toHaveBeenCalledTimes(4);
  expect(() => fleetRead.input.parse({ deploymentId: 'demo', command: 'start' })).toThrow();
});

it.each([null, 'demo'])('capacity_is_not_occupancy (%s unit name)', async unitName => {
  const f = await fixture(); cleanups.push(f.cleanup);
  await writeFile(f.configPath, f.toml.replace('max_concurrency = 2', 'max_concurrency = 5').replace('unit_name = "demo"\n', unitName ? 'unit_name = "demo"\n' : ''));
  await mkdir(join(f.repoDir, '.orbi'));
  for (const name of ['runner.lock', 'runner.pid', 'active-labels.json']) await writeFile(join(f.repoDir, '.orbi', name), 'misleading active occupancy 5');
  const binary = join(f.deployHome, '.orbi/bin/orbi');
  await mkdir(join(f.deployHome, '.orbi/bin'), { recursive: true });
  await writeFile(binary, `#!${process.execPath}\nconsole.log(JSON.stringify(${JSON.stringify(statusDocument())}));`, { mode: 0o700 });
  const repository = await ConfigRepository.load(f.authorization);
  const bin = join(f.root, 'bin'), log = join(f.root, 'argv.jsonl'); await mkdir(bin);
  // The real bounded process port executes this inert stand-in, not live systemd.
  await writeFile(join(bin, 'systemctl'), `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2))+'\\n'); console.log(${JSON.stringify(idle)});`);
  await chmod(join(bin, 'systemctl'), 0o755); vi.stubEnv('PATH', bin);
  const ports = new ReadPorts(repository); cleanups.push(() => ports.dispose());
  const opened = vi.spyOn(filesystem, 'open'); opened.mockClear();
  const result = fleetRead.output.parse(await readFleet(repository, ports, { deploymentId: 'demo' }));
  expect(opened.mock.calls.map(([path]) => path)).toEqual([binary]);
  expect(result).toMatchObject({ state: 'available', data: { configuredCapacity: 5, status: { capacity: 2 } } });
  const prefix = unitName === null ? 'orbi' : 'orbi-demo';
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  expect(calls).toEqual(Array.from({ length: 5 }, (_, i) => ['timer', 'service'].map(unit => [
    '--user', 'show', `${prefix}@${i + 1}.${unit}`,
    '--property=Id,LoadState,ActiveState,SubState,UnitFileState,Result,ExecMainCode,ExecMainStatus,NRestarts,LastTriggerUSec,NextElapseUSecRealtime,NextElapseUSecMonotonic', '--no-pager',
  ])).flat());
  expect(JSON.stringify(calls)).not.toMatch(/Environment|ExecStart|flock|start"|stop"|restart"/);
});

it('registers fleet.read at the actual server entry with startup authorization', async () => {
  const f = await fixture(); cleanups.push(f.cleanup); vi.stubEnv('PASEO_ORBI_CONFIG', f.authorization);
  const handlers = new Map<unknown, (input: unknown) => Promise<unknown>>();
  cleanups.push(contribute({ handle: (contract: unknown, handler: (input: unknown) => Promise<unknown>) => { handlers.set(contract, handler); } } as unknown as PluginServerContext));
  expect(handlers.has(deploymentsList)).toBe(true); expect(handlers.has(fleetRead)).toBe(true);
  await expect(handlers.get(deploymentsConfig)!({ deploymentId: 'unauthorized' })).rejects.toThrow('deployment_unavailable');
  await expect(handlers.get(fleetRead)!({ deploymentId: 'unauthorized' })).rejects.toThrow('deployment_unavailable');
});

it('shares demand-driven status v1, strips pid and retains the last success across failures', async () => {
  const f = await fixture(); cleanups.push(f.cleanup);
  const repository = await ConfigRepository.load(f.authorization);
  let now = Date.now();
  const clock = () => new Date(now);
  const execute = vi.fn().mockResolvedValueOnce(JSON.stringify(statusDocument())).mockResolvedValueOnce(JSON.stringify({ version: 2 }))
    .mockResolvedValueOnce({ source: 'orbi', code: 'rate_limited' });
  const status = new StatusReader(repository, new OrbiCli(repository, execute), clock);
  const ports = { clock, status, process: async () => idle };
  const fleet = () => readFleet(repository, ports, { deploymentId: 'demo' });
  now += 60000; expect(execute).not.toHaveBeenCalled();
  const [first] = await Promise.all([fleet(), status.read('demo'), status.read('demo')]);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][1]).toEqual(['status', '--json']);
  expect(JSON.stringify(first)).not.toMatch(/pid|912345/);
  expect(first.data?.status?.slots[0]).toMatchObject({ slot: 1, held: true, issue: 162 });
  now += 29999; await fleet(); expect(execute).toHaveBeenCalledTimes(1);
  now++;
  for (const code of ['unsupported_version', 'rate_limited']) {
    expect(await fleet()).toMatchObject({ state: 'stale', lastSuccessfulAt: first.lastSuccessfulAt, data: first.data, problems: [{ source: 'orbi', code }] });
    now += 30000;
  }
});
