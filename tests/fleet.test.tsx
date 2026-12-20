import { afterEach, expect, it, vi } from 'vitest';
import { ConfigRepository } from '../server/config';
import { ReadError, ReadPorts } from '../server/read-ports';
import { mkdir, writeFile, chmod, readFile } from 'node:fs/promises';
import * as filesystem from 'node:fs/promises';
import { join } from 'node:path';
vi.mock('node:fs/promises', { spy: true });
import { readFleet } from '../server/fleet';
import { deploymentsConfig, fleetRead, type FleetSnapshot } from '../shared/fleet';
import { fixture } from './helpers/fixtures';
import { statusDocument } from './helpers/status';
import { OrbiCli } from '../server/orbi-cli';
import { StatusReader } from '../server/status';
import { formatLocalTime } from '../client/time';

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

import './helpers/host';
import { host } from './helpers/host';
import React from 'react';
import { create, act, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { Shell } from '../client/shell';
import contribute from '../index.server';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { deploymentsList, type DeploymentCatalog } from '../shared/common';
import type { Observation } from '../shared/common';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const props = { theme: { colors: { foreground: '#eee', foregroundMuted: '#aaa', surface0: '#111' } }, host: { id: 'host-a', label: 'Host A' }, layout: { compact: true, platform: 'ios' }, params: {} } as PluginScreenProps;
const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(2); }); };

it('stale_compact_and_theme', async () => {
  const f = await fixture(); cleanups.push(f.cleanup);
  const second = await fixture(); cleanups.push(second.cleanup);
  await writeFile(second.configPath, second.toml.replace('Example/project', 'Other/repo'));
  await f.save([f.entry, { ...second.entry, id: 'inaccessible', label: 'Inaccessible', repo: 'Other/repo' }, { ...f.entry, id: 'rejected', label: 'Rejected', repo: 'Rejected/repo' }]);
  const repository = await ConfigRepository.load(f.authorization);
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-14T23:00:00Z'));
  const ports = { clock: () => new Date(),
    process: vi.fn(async (id, op) => { if (id === 'inaccessible') throw new ReadError('process_failed'); return op.unit === 'timer' ? timer : idle; }),
    status: statusPort(repository),
  };
  host.readCatalog.mockReset().mockResolvedValue(repository.catalog());
  host.readFleet.mockReset().mockImplementation(input => readFleet(repository, ports, input));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); cleanups.push(() => client.clear());
  const openScreen = vi.fn();
  const tree = (p = props) => <QueryClientProvider client={client}><Shell {...p} route="fleet" openScreen={openScreen} /></QueryClientProvider>;
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(tree()); }); cleanups.push(async () => { await act(async () => renderer.unmount()); });
  await settle(); await settle();
  const text = () => renderer.root.findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
  expect(host.readFleet).not.toHaveBeenCalled();
  const firstReadAt = new Date().toISOString();
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Configured repositories' }).props.onPress()); await settle(); await settle();
  expect(text()).toContain('Demo (Example/project)'); expect(text()).toContain('Inaccessible (Other/repo)'); expect(text()).toContain('Rejected (Rejected/repo)');
  // Overview loads rich detail for the selected deployment only, never every repository.
  expect(text()).toContain('Configured capacity: 2; Occupancy: 1 of 2');
  expect(text()).toContain('Slot 1 · Held for #162'); expect(text()).toContain('Active: inactive');
  expect(text()).toContain('Next ready: #163 Next'); expect(text()).toContain('Last result: #161 Done');
  expect(host.readFleet.mock.calls.map(([input]) => input.deploymentId)).toEqual(['demo']);
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Show details for Inaccessible' }).props.onPress()); await settle();
  expect(text()).toContain('process_failed'); expect(text()).toContain('Status unavailable');
  expect(host.readFleet.mock.calls.map(([input]) => input.deploymentId).sort()).toEqual(['demo', 'inaccessible']);
  // One detail is expanded at a time; return to the selected deployment for the failure path.
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Hide details for Inaccessible' }).props.onPress()); await settle();
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Show details for Demo' }).props.onPress()); await settle();
  expect(host.readCatalog).toHaveBeenCalledTimes(1);
  expect(renderer.root.findAllByType('ScrollView' as any)).toHaveLength(1);
  expect(host.listeners.size).toBe(1);
  expect(renderer.root.findByType('ScrollView' as any).props.contentContainerStyle.padding).toBe(16);
  expect(renderer.root.findAllByType('Text' as any).every(node => node.props.style.color === '#eee')).toBe(true);
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Active work for Demo' }).props.onPress());
  expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: 'demo' } });
  // A collector reports failed reads as an unavailable observation, not an RPC
  // rejection. This real failure path must retain the last successful snapshot too.
  ports.process.mockRejectedValue(new ReadError('process_failed'));
  ports.status = statusPort(repository, '{}');
  await act(async () => { await renderer.root.findByProps({ testID: 'orbi-fleet' }).findAllByProps({ accessibilityLabel: 'Refresh' })[0].props.onPress(); }); await settle();
  expect(text()).toContain('Stale');
  expect(text()).toContain('Slot 1 · Held for #162');
  expect(text()).toContain('Active: inactive');
  expect(text()).toContain('systemd: process_failed');
  expect(text()).toContain('orbi: invalid_response');
  expect(text()).toContain(`Last success: ${formatLocalTime(firstReadAt)}`);
  host.readFleet.mockRejectedValue(new Error('SECRET raw error'));
  const refreshes = renderer.root.findByProps({ testID: 'orbi-fleet' }).findAllByProps({ accessibilityLabel: 'Refresh' });
  await act(async () => { await refreshes[0].props.onPress(); }); await settle();
  expect(text()).toContain('Stale'); expect(text()).toContain('refresh_failed');
  expect(text()).toContain(`Last success: ${formatLocalTime(firstReadAt)}`);
  expect(text()).not.toContain('SECRET');
  await act(async () => { for (const listener of host.listeners) listener('background'); await vi.advanceTimersByTimeAsync(60001); }); await settle();
  expect(text()).toContain('Stale'); expect(text()).toContain(`Observed: ${formatLocalTime(firstReadAt)}`);
  // #134: no displayed time keeps the raw ISO stamp.
  expect(text()).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  const light = { ...props, layout: { compact: false, platform: 'web' }, theme: { colors: { foreground: '#222', foregroundMuted: '#555', surface0: '#fff' } } } as PluginScreenProps;
  await act(async () => renderer.update(tree(light)));
  expect(renderer.root.findByType('ScrollView' as any).props.contentContainerStyle.padding).toBe(24);
  for (const node of renderer.root.findAllByType('Text' as any)) expect(node.props.style.color).toBe('#222');
});

// One slot's worker and timer are separate systemd units. Fixtures state every
// fact explicitly so a summary can only be right when it pairs by unit ID.
const unitSnapshot = (id: string, fields: Partial<FleetSnapshot['units'][number]> = {}): FleetSnapshot['units'][number] => ({
  id, loadState: 'loaded', activeState: null, subState: null, unitFileState: null, result: null,
  lastTrigger: null, nextTrigger: null, problems: [], ...fields,
});
type FleetObservation = Observation<FleetSnapshot>;
const fleetSnapshot = (units: FleetSnapshot['units'], configuredCapacity = Math.max(1, units.length / 2)): FleetObservation => fleetRead.output.parse({
  state: 'available', observedAt: '2026-11-14T23:00:00.000Z', lastSuccessfulAt: '2026-11-14T23:00:00.000Z', problems: [],
  data: { deploymentId: 'demo', repo: 'Example/project', profile: 'orbi-0.7.41-release', configuredCapacity, units, status: null },
});
const renderFleet = async (snapshot: FleetObservation, controls: DeploymentCatalog['entries'][number]['controls'] = null) => {
  const selectedProps = { ...props, params: { deploymentId: 'demo' } };
  vi.useFakeTimers(); vi.setSystemTime('2026-11-14T23:00:00Z');
  host.readCatalog.mockReset().mockResolvedValue({ state: 'configured', problems: [], entries: [
    { id: 'demo', label: 'Demo', repo: 'Example/project', adapter: 'orbi', status: 'available', problems: [], controls },
  ] });
  host.readFleet.mockReset().mockResolvedValue(snapshot);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<QueryClientProvider client={client}><Shell {...selectedProps} route="fleet" openScreen={vi.fn()} /></QueryClientProvider>); });
  cleanups.push(async () => { await act(async () => renderer.unmount()); client.clear(); });
  await settle(); await settle();
  const text = () => renderer.root.findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
  const summaries = () => renderer.root.findAll(node => node.props.accessibilityRole === 'summary').map(node => node.children.join(''));
  const update = async (next: PluginScreenProps) => {
    const tree = (p: PluginScreenProps) => <QueryClientProvider client={client}><Shell {...p} route="fleet" openScreen={vi.fn()} /></QueryClientProvider>;
    await act(async () => renderer.update(tree({ ...next, params: selectedProps.params }))); await settle(); await settle();
  };
  return { renderer, text, summaries, update };
};

it('pairs each selected slot summary by unit ID instead of response order', async () => {
  // Response order is deliberately interleaved; each row may use only its own facts.
  const { renderer, text, summaries, update } = await renderFleet(fleetSnapshot([
    unitSnapshot('orbi-demo@1.timer', { activeState: 'active', subState: 'waiting', unitFileState: 'enabled', lastTrigger: 'Sat 2026-11-14 22:00:00 UTC', nextTrigger: 'Sat 2026-11-14 22:30:00 UTC' }),
    unitSnapshot('orbi-demo@2.service', { activeState: 'active', subState: 'running' }),
    unitSnapshot('orbi-demo@1.service', { activeState: 'inactive', subState: 'dead', unitFileState: 'static', result: 'success' }),
    unitSnapshot('orbi-demo@2.timer', { activeState: 'inactive', subState: 'dead', unitFileState: 'disabled' }),
  ]));
  expect(summaries()).toEqual([
    'Slot 1 · Worker idle · Timer waiting · Next trigger Sat 2026-11-14 22:30:00 UTC',
    'Slot 2 · Worker running · Timer inactive · Next trigger unknown',
  ]);
  // Numeric slot order, summary before that slot's raw state/result/problem details.
  expect(text().indexOf('Slot 1 ·')).toBeLessThan(text().indexOf('orbi-demo@1.service'));
  expect(text().indexOf('orbi-demo@1.service')).toBeLessThan(text().indexOf('Slot 2 ·'));
  expect(text().indexOf('Slot 2 ·')).toBeLessThan(text().indexOf('orbi-demo@2.timer'));
  // Raw trigger values and their time context survive.
  expect(text()).toContain('Last trigger: Sat 2026-11-14 22:00:00 UTC; Next trigger (realtime): Sat 2026-11-14 22:30:00 UTC');
  expect(text()).toContain('Unit file: disabled; Service/timer result: unavailable');
  // Separate units: a waiting timer is not a worker start, idle is not a completed issue.
  expect(text()).toContain('Worker and timer are separate units');
  expect(summaries()[0]).not.toMatch(/closed|completed|success|issue/i);
  // Grouping is client-only: expanding and collapsing the same selection adds no read.
  expect(host.readFleet).toHaveBeenCalledTimes(1);
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Hide details for Demo' }).props.onPress()); await settle();
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Show details for Demo' }).props.onPress()); await settle();
  expect(summaries()).toHaveLength(2);
  expect(host.readFleet).toHaveBeenCalledTimes(1);
  // A host switch still reads only its own selected deployment, and the summary
  // is rebuilt from that observation rather than from a second read.
  host.hosts.push({ serverId: 'host-b', label: 'Host B', status: 'online' });
  cleanups.push(() => { host.hosts = host.hosts.filter(candidate => candidate.serverId !== 'host-b'); });
  await update({ ...props, host: { id: 'host-b', label: 'Host B' } } as PluginScreenProps);
  expect(host.readFleet).toHaveBeenCalledTimes(2);
  expect(host.readFleet).toHaveBeenLastCalledWith({ deploymentId: 'demo' });
  expect(summaries()).toHaveLength(2);
});

it('keeps failed, inactive, unknown and not-found slot facts apart with the reported next trigger', async () => {
  const { renderer, text, summaries } = await renderFleet(fleetSnapshot([
    unitSnapshot('orbi-demo@1.service', { activeState: 'failed', subState: 'failed', result: 'exit-code' }),
    unitSnapshot('orbi-demo@1.timer', { activeState: 'inactive', subState: 'dead' }),
    unitSnapshot('orbi-demo@2.service', { activeState: 'active', subState: 'exited', result: 'success' }),
    unitSnapshot('orbi-demo@2.timer', { activeState: 'active', subState: 'waiting', nextTrigger: 'Sat 2026-11-14 22:30:00 UTC' }),
    unitSnapshot('orbi-demo@3.service', { loadState: null, problems: [{ source: 'systemd', code: 'process_failed' }] }),
    unitSnapshot('orbi-demo@3.timer', { activeState: 'active', subState: 'waiting' }),
    unitSnapshot('orbi-demo@4.service', { loadState: 'not-found', activeState: 'inactive', subState: 'dead' }),
    // A disabled unit file is not the timer's runtime state: it is still waiting.
    unitSnapshot('orbi-demo@4.timer', { activeState: 'active', subState: 'waiting', unitFileState: 'disabled', nextTrigger: 'Sat 2026-11-14 23:00:00 UTC' }),
    unitSnapshot('orbi-demo@5.service', { activeState: 'inactive', subState: 'dead', result: 'success' }),
    unitSnapshot('orbi-demo@5.timer', { activeState: 'failed', subState: 'failed' }),
  ], 5));
  expect(summaries()).toEqual([
    'Slot 1 · Worker failed · Timer inactive · Next trigger unknown',
    'Slot 2 · Worker active/exited · Timer waiting · Next trigger Sat 2026-11-14 22:30:00 UTC',
    'Slot 3 · Worker unknown · Timer waiting · Next trigger unknown',
    'Slot 4 · Worker not found · Timer waiting · Next trigger Sat 2026-11-14 23:00:00 UTC',
    'Slot 5 · Worker idle · Timer failed · Next trigger unknown',
  ]);
  // A failed worker and an inactive timer show both facts; inactive is not failed.
  expect(summaries()[0]).toContain('Worker failed · Timer inactive');
  expect(summaries()[0]).not.toContain('Timer failed');
  // Success is not a completed issue; the per-unit problem stays.
  expect(summaries()[4]).toContain('Worker idle · Timer failed');
  expect(text()).toContain('Service/timer result: success');
  expect(text()).toContain('systemd: process_failed');
  // Partial/stale observation keeps the independently observed slot facts fresh-labelled.
  host.readFleet.mockRejectedValue(new Error('transport unavailable'));
  await act(async () => { await renderer.root.findByProps({ testID: 'orbi-fleet' }).findAllByProps({ accessibilityLabel: 'Refresh' })[0].props.onPress(); });
  await settle();
  expect(text()).toContain('Stale');
  expect(text()).toContain(`Last success: ${formatLocalTime('2026-11-14T23:00:00.000Z')}`);
  expect(summaries()).toHaveLength(5);
  expect(host.readFleet).toHaveBeenCalledTimes(2);
});

// #128: the Fleet detail must not claim that no controls change services. The
// catalog entry the row already has says whether the operator granted any, so
// the sentence points at the grant or states plainly that there is none.
it('points a granted deployment at Services → Details for its service actions', async () => {
  const { text } = await renderFleet(fleetSnapshot([unitSnapshot('orbi-demo@1.service', { activeState: 'inactive', subState: 'dead' })]),
    { actions: ['start', 'stop', 'restart'], slots: 2 });
  expect(text()).toContain('This view only reads. Granted Start, Stop and Restart are on Services → Details.');
  expect(text()).toContain('Unit reads unavailable? Ask the operator to check user-unit access, then Refresh.');
  expect(text()).not.toContain('No controls change services');
  // The grant comes from the catalog the row already has: no extra read.
  expect(host.readFleet).toHaveBeenCalledTimes(1);
});

it('says no service actions are granted for a read-only deployment', async () => {
  const { text } = await renderFleet(fleetSnapshot([]), null);
  expect(text()).toContain('This view only reads. No service actions are granted for this repository.');
  expect(text()).not.toContain('Granted Start, Stop and Restart');
  expect(text()).not.toContain('No controls change services');
  expect(host.readFleet).toHaveBeenCalledTimes(1);
});

it('registers fleet.read at the actual server entry with startup authorization', async () => {
  const f = await fixture(); cleanups.push(f.cleanup); vi.stubEnv('PASEO_ORBI_CONFIG', f.authorization);
  const handlers = new Map<unknown, (input: unknown) => Promise<unknown>>();
  cleanups.push(contribute({ handle: (contract: unknown, handler: (input: unknown) => Promise<unknown>) => { handlers.set(contract, handler); } } as unknown as PluginServerContext));
  expect(handlers.has(deploymentsList)).toBe(true); expect(handlers.has(fleetRead)).toBe(true);
  await expect(handlers.get(deploymentsConfig)!({ deploymentId: 'unauthorized' })).rejects.toThrow('deployment_unavailable');
  await expect(handlers.get(fleetRead)!({ deploymentId: 'unauthorized' })).rejects.toThrow('deployment_unavailable');
});

it('repository_change_scopes_fresh_capacity_status_and_failed_refresh', async () => {
  vi.useFakeTimers(); vi.setSystemTime('2026-11-14T23:00:00Z');
  const catalog = (repo: string) => ({ state: 'configured', problems: [], entries: [
    { id: 'demo', label: 'Demo', repo, status: 'available', problems: [], controls: null },
  ] });
  const observation = (repo: string, capacity: number, outcome: string) => fleetRead.output.parse({
    state: 'available', observedAt: new Date().toISOString(), lastSuccessfulAt: new Date().toISOString(), problems: [],
    data: { deploymentId: 'demo', repo, profile: 'orbi-0.7.41-release', configuredCapacity: capacity, units: [],
      status: { capacity, slots: [], base: { branch: 'main', sha: null }, confirmed: null, active: [], ready: { number: 3, title: outcome }, result: null } },
  });
  const a = observation('Example/project', 2, 'A_STATUS'), b = observation('Reassigned/project', 5, 'B_STATUS');
  host.readCatalog.mockReset().mockResolvedValue(catalog('Example/project'));
  host.readFleet.mockReset().mockResolvedValue(a);
  const client = new QueryClient();
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<QueryClientProvider client={client}><Shell {...props} route="fleet" openScreen={vi.fn()} /></QueryClientProvider>); });
  cleanups.push(async () => { await act(async () => renderer.unmount()); client.clear(); });
  await settle(); await settle();
  const text = () => renderer.root.findAllByType('Text' as any).map(n => n.children.join('')).join('\n');
  const setCatalog = async (repo: string) => {
    await act(async () => { client.setQueryData(['paseo-orbi', 'host-a', 'catalog', 'deployments.list'], {
      state: 'available', observedAt: new Date().toISOString(), lastSuccessfulAt: new Date().toISOString(), problems: [], data: catalog(repo),
    }); }); await settle(); await settle();
  };
  expect(host.readFleet).not.toHaveBeenCalled();
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Configured repositories' }).props.onPress()); await settle(); await settle();
  expect(text()).toContain('Configured capacity: 2'); expect(text()).toContain('A_STATUS');
  // #138: the configured-repository panel names its freshness with the one word set.
  expect(renderer.root.findAllByProps({ accessibilityLabel: 'Observation status: Current' })).toHaveLength(1);
  expect(text().split('\n')).toContain('Current');
  expect(text().split('\n')).not.toContain('available');
  let reject!: (error: Error) => void;
  host.readFleet.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await setCatalog('Reassigned/project');
  expect(host.readFleet).toHaveBeenCalledTimes(2);
  expect(host.readFleet).toHaveBeenLastCalledWith(fleetRead.input.parse({ deploymentId: 'demo' }));
  expect(text()).toContain('Loading'); expect(text()).not.toContain('Configured capacity: 2'); expect(text()).not.toContain('A_STATUS');
  await act(async () => reject(new Error('transport unavailable'))); await settle();
  expect(text()).toContain('Unavailable'); expect(text()).toContain('filesystem: refresh_failed'); expect(text()).not.toContain('A_STATUS');
  const refresh = async () => { await act(async () => { await renderer.root.findByProps({ testID: 'orbi-fleet' }).findByProps({ accessibilityLabel: 'Refresh' }).props.onPress(); }); await settle(); };
  host.readFleet.mockResolvedValue(b); await refresh();
  expect(text()).toContain('Configured capacity: 5'); expect(text()).toContain('B_STATUS');
  host.readFleet.mockRejectedValue(new Error('transport unavailable')); await refresh();
  expect(text()).toContain('Stale'); expect(text()).toContain('B_STATUS'); expect(text()).not.toContain('A_STATUS');
  // Returning to the same fresh identity must still reuse its cache, not clear it.
  const calls = host.readFleet.mock.calls.length;
  await setCatalog('Example/project');
  expect(text()).toContain('A_STATUS'); expect(text()).not.toContain('B_STATUS');
  expect(host.readFleet).toHaveBeenCalledTimes(calls);
});

it('shows effective settings on open, reuses them for five minutes and refreshes policy independently', async () => {
  const keys = { max_concurrency: { value: 1, source: 'host' }, dispatch_label: { value: 'ai-ready', source: 'default' },
    active_milestone: { value: null, source: 'default' }, base_branch: { value: 'main', source: 'repository' } };
  host.readConfig.mockClear().mockResolvedValueOnce({ policy: { state: 'absent' }, keys })
    .mockResolvedValueOnce({ policy: { state: 'invalid', reason: 'unknown policy key' }, keys })
    .mockRejectedValueOnce(new Error('unsupported_version'));
  const { text, renderer } = await renderFleet(fleetSnapshot([]));
  const press = async (accessibilityLabel: string) => {
    await act(async () => { renderer.root.findByProps({ testID: 'orbi-fleet' }).findByProps({ accessibilityLabel }).props.onPress(); }); await settle();
  };
  expect(text()).toContain('Repository policy: absent');
  for (const row of ['Max concurrency: 1 (host)', 'Dispatch label: ai-ready (default)', 'Active milestone: unset (default)', 'Base branch: main (repository)']) expect(text()).toContain(row);
  await press('Hide details for Demo');
  await act(async () => { await vi.advanceTimersByTimeAsync(299000); });
  await press('Show details for Demo');
  expect(host.readConfig.mock.calls).toEqual([[{ deploymentId: 'demo' }]]);
  await press('Refresh');
  expect(host.readConfig).toHaveBeenLastCalledWith({ deploymentId: 'demo', manualRefresh: true });
  expect(text()).toContain('Repository policy: invalid'); expect(text()).toContain('unknown policy key');
  await press('Hide details for Demo');
  await act(async () => { await vi.advanceTimersByTimeAsync(300001); });
  await press('Show details for Demo');
  expect(host.readConfig).toHaveBeenCalledTimes(3);
  expect(host.readConfig).toHaveBeenLastCalledWith({ deploymentId: 'demo' });
  expect(text()).toContain('Settings unavailable (unsupported_version)');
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
