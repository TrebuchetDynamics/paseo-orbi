import { writeFile } from 'node:fs/promises';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { afterEach, expect, it, vi } from 'vitest';
import contribute from '../index.server';
import { ConfigRepository } from '../server/config';
import { OrbiCli } from '../server/orbi-cli';
import { ReadError, ReadPorts } from '../server/read-ports';
import { servicesBoard, servicesWork, type Work } from '../shared/board';
import { servicesInventory } from '../shared/services';
import { deploymentsList } from '../shared/common';
import { discoveryHost } from './helpers/discovery';
import { fixture } from './helpers/fixtures';
import { statusDocument } from './helpers/status';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); vi.restoreAllMocks(); vi.useRealTimers(); });
async function setup(mode: 'busy' | 'workers' | 'normal' = 'normal') {
  const f = await fixture(); cleanups.push(f.cleanup);
  const entries = await Promise.all(['alpha', 'beta', 'gamma'].map(async id => {
    const repo = `Example/${id}`, configPath = `${f.root}/${id}.toml`;
    const selection = id === 'alpha' ? 'pi_model="gpt-6.3-astra"\npi_thinking="high"' : 'pi_model="gpt-6.2-sol"';
    await writeFile(configPath, id === 'gamma' ? 'invalid =' : f.toml.replace('"demo"', `"${id}"`).replace('Example/project', repo)
      + `pi_provider="openai"\npi_providers="${f.root}/private.json"\n${selection}`);
    return { ...f.entry, id, repo, configPath };
  }));
  discoveryHost(...entries);
  const port = ReadPorts.prototype;
  let now = Date.now();
  vi.spyOn(port, 'clock').mockImplementation(() => new Date(now));
  vi.mocked(port.hostInventory).mockImplementation(async source => source === 'installed' ? '' : [
    'orbi-alpha@1.service loaded active running', 'orbi-gamma@1.service loaded inactive dead',
    mode === 'workers' ? 'orbi-beta@1.service loaded activating start' : 'orbi-beta@1.timer loaded active waiting',
  ].join('\n'));
  if (mode === 'busy') vi.mocked(port.unitEnvironment).mockRejectedValueOnce(new ReadError('process_limit'));
  const handlers = new Map<unknown, (input: unknown) => Promise<unknown>>();
  cleanups.push(contribute({ handle: handlers.set.bind(handlers) } as unknown as PluginServerContext));
  return { port, advance: (ms = 61000) => { now += ms; }, settle: () => handlers.get(deploymentsList)!({}),
    inventory: async () => servicesInventory.output.parse(await handlers.get(servicesInventory)!({})),
    board: async (manualRefresh = false) => {
      const value = await handlers.get(servicesBoard)!({ manualRefresh });
      expect(JSON.stringify(value)).not.toContain(f.root);
      return servicesBoard.output.parse(value);
    }, work: async () => {
      const result = await handlers.get(servicesWork)!({});
      servicesWork.output.parse(result);
      return result as Work; // Keep the actual response to check for late mutations.
    } };
}

it('joins local service states to safe model selections even with a rejected TOML', async () => {
  const f = await setup();
  expect((await f.board()).services).toMatchObject([
    { group: 'orbi-alpha', deploymentId: 'alpha', state: 'running', setup: 'ok', capacity: 2, model: { provider: 'openai', model: 'gpt-6.3-astra', thinking: 'high' } },
    { group: 'orbi-beta', state: 'idle', model: { model: 'gpt-6.2-sol', thinking: null } },
    { group: 'orbi-gamma', state: 'stopped', deploymentId: null, setup: 'invalid', model: null },
  ]);
});

it('returns stale discovery while gh is blocked and reuses the settled refresh', async () => {
  const f = await setup(); await f.board(); f.advance(); vi.clearAllMocks();
  let release!: () => void;
  const blocked = new Promise<string>(resolve => { release = () => resolve('{"login":"publisher-canary"}'); });
  vi.mocked(f.port.githubAccount).mockReturnValueOnce(blocked);
  try {
    const board = await f.board();
    expect(board.services).toHaveLength(3);
    await vi.waitFor(() => expect(f.port.githubAccount).toHaveBeenCalledTimes(1));
    expect(await f.board()).toEqual(board);
    expect(f.port.orbiVersion).not.toHaveBeenCalled();
    f.advance(35000); // Discovery time must not consume the next snapshot’s lifetime.
  } finally { release(); }
  await f.settle(); expect(f.port.orbiVersion).not.toHaveBeenCalled();
  await f.board(); // Renew the 30 s host inventory.
  f.advance(26000); vi.clearAllMocks(); await f.board();
  expect(f.port.hostInventory).not.toHaveBeenCalled();
  expect(f.port.githubAccount).not.toHaveBeenCalled(); expect(f.port.orbiVersion).not.toHaveBeenCalled();
}, 3000);

it('reports host contention between discovery passes and recovers on Refresh', async () => {
  const f = await setup();
  expect((await f.board()).services).toHaveLength(3);
  f.advance(31000);
  vi.mocked(f.port.hostInventory).mockRejectedValueOnce(new ReadError('process_limit'))
    .mockRejectedValueOnce(new ReadError('process_limit'));
  const board = await f.board();
  expect(board.problems).toContainEqual({ source: 'systemd', code: 'process_limit' });
  expect(board.problems).not.toContainEqual({ source: 'systemd', code: 'incomplete' });
  expect((await f.board(true)).services).toHaveLength(3);
});

it('keeps a host timeout alongside an unrepresentable inventory problem', async () => {
  const f = await setup();
  await f.board(); f.advance(31000);
  vi.mocked(f.port.hostInventory).mockResolvedValueOnce('malformed')
    .mockRejectedValueOnce(new ReadError('process_timeout'));
  expect((await f.board()).problems).toEqual([
    { source: 'systemd', code: 'incomplete' }, { source: 'systemd', code: 'process_timeout' },
  ]);
});

it('distinguishes a missing config from rejected TOML', async () => {
  const f = await setup(); await f.board();
  vi.mocked(f.port.unitEnvironment).mockResolvedValueOnce('');
  expect((await f.board(true)).services[0]).toMatchObject({ deploymentId: null, setup: 'missing', model: null });
});

it('reports unknown on first busy discovery and recovers on manual refresh', async () => {
  const f = await setup('busy');
  expect((await f.board()).services.map(s => s.setup)).toEqual(['unknown', 'unknown', 'unknown']);
  expect((await f.board(true)).services[0].setup).toBe('ok');
});

function status(id: string) {
  const data = statusDocument(`Example/${id}`, [[id === 'alpha' ? 42 : 43, 'c7aa0bbb']]);
  const observations = data.repositories[0].active[0].observations;
  observations.unshift({ ...observations[0], kind: 'edit', at: '2026-11-15T23:00:00Z' });
  return { ok: true as const, data };
}

it('starts both worker reads before either finishes and projects latest activity', async () => {
  const f = await setup('workers');
  let start!: () => void, count = 0;
  const both = new Promise<void>(resolve => { start = resolve; });
  vi.spyOn(OrbiCli.prototype, 'run').mockImplementation(async id => {
    if (++count === 2) start(); await both; return status(id);
  });
  expect((await f.work()).work).toMatchObject([
    { deploymentId: 'alpha', slot: 1, issue: { number: 42, title: 'Issue 42' }, activity: { kind: 'edit', at: '2026-11-15T23:00:00Z' } },
    { deploymentId: 'beta', slot: 1, issue: { number: 43 } },
  ]);
}, 3000);

it('keeps the failed worker slot and the other issue, then recovers', async () => {
  const f = await setup('workers');
  vi.spyOn(OrbiCli.prototype, 'run').mockImplementation(async id => status(id))
    .mockResolvedValueOnce({ ok: false, problem: { source: 'orbi', code: 'process_failed' } });
  expect(await f.work()).toMatchObject({ state: 'partial', problems: [{ code: 'process_failed' }], work: [
    { deploymentId: 'alpha', slot: 1, issue: null, activity: null, read: 'failed' }, { deploymentId: 'beta', issue: { number: 43 }, read: 'done' },
  ] });
  f.advance(); expect((await f.work()).work[0].issue?.number).toBe(42);
});

// Hold discovery at the handler boundary, independently of filesystem timing.
async function timedWorkers() {
  const f = await setup('workers');
  const inventory = await f.inventory();
  const discovery = vi.spyOn(ConfigRepository.prototype, 'services').mockResolvedValue(inventory);
  const run = vi.spyOn(OrbiCli.prototype, 'run').mockImplementation(async id => status(id));
  vi.useFakeTimers({ now: f.port.clock() });
  vi.mocked(f.port.clock).mockImplementation(() => new Date());
  return { work: f.work, discovery, inventory, run };
}

async function atDeadline(work: Promise<Work>) {
  const answered = vi.fn();
  void work.then(answered);
  await vi.advanceTimersByTimeAsync(19999);
  expect(answered).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(answered).toHaveBeenCalledOnce();
  const result = await work;
  expect(result.observedAt).toBe(new Date().toISOString());
  return result;
}

it('answers unavailable at 20 s even if discovery has not returned', async () => {
  const f = await timedWorkers();
  let release!: () => void;
  f.discovery.mockReturnValueOnce(new Promise(resolve => { release = () => resolve(f.inventory); }));
  const result = await atDeadline(f.work());
  const expected = { state: 'unavailable', observedAt: new Date().toISOString(), work: [], problems: [{ source: 'config', code: 'deadline' }] };
  expect(result).toEqual(expected);
  release(); await vi.advanceTimersByTimeAsync(1);
  expect(result).toEqual(expected);
  expect(f.run).not.toHaveBeenCalled();
});

it.each([0, 12000])('returns the finished issue and a reading slot after %i ms discovery within the 20 s budget', async delay => {
  const f = await timedWorkers();
  let finish!: () => void;
  f.run.mockImplementation(async id => id === 'alpha' ? status(id) : new Promise(resolve => { finish = () => resolve(status(id)); }));
  f.discovery.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(f.inventory), delay)));
  const result = await atDeadline(f.work());
  expect(result).toMatchObject({ state: 'available', problems: [], work: [
    { deploymentId: 'alpha', issue: { number: 42 }, read: 'done' },
    { deploymentId: 'beta', slot: 1, issue: null, activity: null, read: 'reading' },
  ] });
  finish(); await vi.advanceTimersByTimeAsync(1);
  expect((await f.work()).work[1]).toMatchObject({ issue: { number: 43 }, read: 'done' });
  expect(f.run).toHaveBeenCalledTimes(2);
  expect(result.work[1]).toMatchObject({ issue: null, read: 'reading' });
});

it('uses the last success at 61 s but not three minutes later while the next read is pending', async () => {
  const f = await timedWorkers();
  expect((await f.work()).work[1].issue?.number).toBe(43);
  vi.advanceTimersByTime(61000);
  f.run.mockImplementation(async id => id === 'alpha' ? status(id) : new Promise(() => {}));
  expect((await atDeadline(f.work())).work[1]).toMatchObject({ issue: { number: 43 }, read: 'done' });
  vi.advanceTimersByTime(99000);
  expect((await atDeadline(f.work())).work[1]).toMatchObject({ issue: null, read: 'reading' });
});

it('keeps failures partial even with recent data and treats process contention as unfinished', async () => {
  const f = await timedWorkers();
  await f.work();
  f.run.mockImplementation(async id => ({ ok: false, problem: { source: 'orbi', code: id === 'alpha' ? 'process_failed' : 'process_limit' } }));
  vi.advanceTimersByTime(120000);
  expect(await f.work()).toMatchObject({ state: 'partial', problems: [{ code: 'process_failed' }], work: [
    { read: 'done', issue: { number: 42 } }, { read: 'done', issue: { number: 43 } },
  ] });
  vi.advanceTimersByTime(1);
  expect((await f.work()).work).toMatchObject([{ read: 'failed', issue: null }, { read: 'reading', issue: null }]);
});

it('replaces a previous issue with one done row per working slot when the new status names none', async () => {
  const f = await timedWorkers();
  expect((await f.work()).work[0].issue?.number).toBe(42);
  vi.advanceTimersByTime(31000);
  const alpha = f.inventory.groups.find(group => group.deploymentId === 'alpha')!;
  alpha.units.push({ ...alpha.units[0], id: 'orbi-alpha@2.service' });
  f.run.mockResolvedValueOnce({ ok: true, data: statusDocument('Example/alpha', []) });
  const result = await f.work();
  expect(result.observedAt).toBe(new Date().toISOString());
  expect(result.work.filter(row => row.deploymentId === 'alpha')).toMatchObject([
    { slot: 1, read: 'done', issue: null, activity: null }, { slot: 2, read: 'done', issue: null, activity: null },
  ]);
});
