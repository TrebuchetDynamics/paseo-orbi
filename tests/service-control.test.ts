import { discover, discoveryHost } from './helpers/discovery';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import contribute from '../index.server';
import { ReadPorts } from '../server/read-ports';
import { createServiceControl, executeControl, type ControlPort, type ControlRun } from '../server/service-control';
import { createServiceInventory } from '../server/service-inventory';
import { servicesControl } from '../shared/service-control';
import type { ControlAction } from '../shared/common';
import { fixture } from './helpers/fixtures';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const setup = async () => { const f = await fixture(); cleanups.push(f.cleanup); return f; };

const idle = 'LoadState=loaded\nActiveState=inactive\nSubState=dead\n';
const running = 'LoadState=loaded\nActiveState=active\nSubState=running\n';
const failed = 'LoadState=loaded\nActiveState=failed\nSubState=failed\n';
// A real absolute argv, used only to prove the adapter passes the operator's
// exact tokens; the adapter never builds one itself.
const argv = [process.execPath, '-e', 'process.exit(0)', '{unit}'];
const grant = (actions: ControlAction[] = ['start', 'stop', 'restart'], command: string[] = argv) => ({
  admittedClientsOperate: true as const, actions,
  commands: Object.fromEntries(actions.map(action => [action, command])),
});
// Exercise the isolated lifecycle adapter with synthetic authority only.
async function loaded(options: { controls?: ReturnType<typeof grant> } = {}) {
  const f = await setup();
  const repository = await discover(f.entry);
  const controls = options.controls;
  if (controls) vi.spyOn(repository, 'controlGrant').mockImplementation((id, action, slot) => {
    if (id !== 'demo') return { ok: false, reason: 'deployment_unavailable' };
    if (!controls.actions.includes(action)) return { ok: false, reason: 'action_not_approved' };
    if (!Number.isInteger(slot) || slot < 1 || slot > 2) return { ok: false, reason: 'target_out_of_range' };
    return { ok: true, argv: controls.commands[action].map(token => token === '{unit}' ? `orbi-demo@${slot}.service` : token) };
  });
  return { f, repository };
}
function port(options: { run?: () => ControlRun; show?: () => string } = {}) {
  const runs: string[][] = [];
  const shows: Array<[string, number]> = [];
  const control: ControlPort = {
    now: () => new Date('2026-11-21T00:00:00.000Z'),
    run: vi.fn(async (tokens: readonly string[]): Promise<ControlRun> => { runs.push([...tokens]); return options.run?.() ?? { state: 'exited', code: 0 }; }),
    show: vi.fn(async (deploymentId: string, slot: number) => { shows.push([deploymentId, slot]); return options.show?.() ?? idle; }),
  };
  return { port: control, runs, shows };
}

describe('operator-granted service controls', () => {
  it('reaches only the exact approved target of the approved deployment', async () => {
    const { repository } = await loaded({ controls: grant() });
    const first = port();
    const control = createServiceControl({ repository, port: first.port });
    const started = await control({ deploymentId: 'demo', slot: 2, action: 'start' });
    expect(started).toMatchObject({ outcome: 'succeeded', reason: null, deploymentId: 'demo', slot: 2, action: 'start', actor: null });
    expect(first.runs).toEqual([[process.execPath, '-e', 'process.exit(0)', 'orbi-demo@2.service']]);
    expect(first.shows).toEqual([['demo', 2]]);
    const second = port();
    await createServiceControl({ repository, port: second.port })({ deploymentId: 'demo', slot: 1, action: 'stop' });
    expect(second.runs).toEqual([[process.execPath, '-e', 'process.exit(0)', 'orbi-demo@1.service']]);
  });

  it('discards the cached host inventory snapshot only after a successful action', async () => {
    const { repository } = await loaded({ controls: grant(['start']) });
    let active = true;
    const calls: string[] = [];
    const inventory = createServiceInventory({ enabled: true, claims: () => [], port: {
      clock: () => new Date('2026-11-21T00:00:00Z'),
      hostInventory: vi.fn(async (operation: 'runtime' | 'installed') => {
        calls.push(operation);
        return operation === 'runtime'
          ? 'orbi-demo@1.service loaded ' + (active ? 'active running' : 'inactive dead') + ' Orbi Runner\n'
          : 'orbi-demo@.service disabled\n';
      }),
    } });
    const activeState = async () => (await inventory({})).groups.flatMap(group => group.units)
      .find(unit => unit.id === 'orbi-demo@1.service')?.runtime?.activeState;
    const control = (run: () => ControlRun) => createServiceControl({
      repository, port: port({ run }).port, onSucceeded: () => inventory.invalidate(),
    });
    expect(await activeState()).toBe('active');
    expect(calls).toEqual(['runtime', 'installed']);

    // Success because the command exited 0 and the resulting state was observed.
    const succeeded = await control(() => { active = false; return { state: 'exited', code: 0 }; })({ deploymentId: 'demo', slot: 1, action: 'start' });
    expect(succeeded.outcome).toBe('succeeded');
    expect(await activeState()).toBe('inactive');
    expect(calls).toEqual(['runtime', 'installed', 'runtime', 'installed']);

    // Failed, unknown and denied outcomes keep the cached snapshot: the changed
    // host state stays invisible within the 30-second window.
    active = true;
    expect((await control(() => ({ state: 'exited', code: 3 }))({ deploymentId: 'demo', slot: 1, action: 'start' })).outcome).toBe('failed');
    expect(await activeState()).toBe('inactive');
    expect(calls).toHaveLength(4);
    expect((await control(() => ({ state: 'timeout' }))({ deploymentId: 'demo', slot: 1, action: 'start' })).outcome).toBe('unknown');
    expect(await activeState()).toBe('inactive');
    expect(calls).toHaveLength(4);
    // 'stop' is not in this grant, so it is denied before any execution.
    expect((await control(() => ({ state: 'exited', code: 0 }))({ deploymentId: 'demo', slot: 1, action: 'stop' })).outcome).toBe('denied');
    expect(await activeState()).toBe('inactive');
    expect(calls).toHaveLength(4);
  });

  it('denies forged, unknown, stale, revoked and unapproved requests before mutation', async () => {
    // No operator grant at all: monitoring still works, controls do not exist.
    const unapproved = await loaded();
    const none = port();
    expect(await createServiceControl({ repository: unapproved.repository, port: none.port })({ deploymentId: 'demo', slot: 1, action: 'start' }))
      .toMatchObject({ outcome: 'denied', reason: 'action_not_approved', observed: null, finishedAt: null });
    expect(unapproved.repository.catalog().entries[0].controls).toBeNull();
    expect(none.runs).toHaveLength(0);

    // Only start is granted: stop on the same exact target is still denied.
    const { repository } = await loaded({ controls: grant(['start']) });
    const partial = port();
    const control = createServiceControl({ repository, port: partial.port });
    expect(await control({ deploymentId: 'demo', slot: 1, action: 'stop' })).toMatchObject({ outcome: 'denied', reason: 'action_not_approved' });
    // Unknown/foreign deployment id, out-of-range and non-integer slots.
    for (const request of [
      { deploymentId: 'other', slot: 1, action: 'start' as const },
      { deploymentId: 'Demo', slot: 1, action: 'start' as const },
      { deploymentId: 'demo', slot: 3, action: 'start' as const },
      { deploymentId: 'demo', slot: 0, action: 'start' as const },
      { deploymentId: 'demo', slot: 1.5, action: 'start' as const },
    ]) {
      expect(await control(request)).toMatchObject({ outcome: 'denied' });
    }
    expect(partial.runs).toHaveLength(0);
    // A withdrawn grant refuses before any execution.
    const aborted = new AbortController(); aborted.abort();
    const revoked = port();
    expect(await createServiceControl({ repository, port: revoked.port, signal: aborted.signal })({ deploymentId: 'demo', slot: 1, action: 'start' }))
      .toMatchObject({ outcome: 'denied', reason: 'disposed' });
    expect(revoked.runs).toHaveLength(0);
    // Every denial names a bounded reason vocabulary and never leaks the argv.
    expect(JSON.stringify(await control({ deploymentId: 'demo', slot: 1, action: 'stop' }))).not.toContain(process.execPath);
  });

  it('rechecks the operator grant immediately before execution', async () => {
    const { repository } = await loaded({ controls: grant(['restart']) });
    const lifetime = new AbortController();
    const subject = port({ show: () => { lifetime.abort(); return failed; } });
    const control = createServiceControl({ repository, port: subject.port, signal: lifetime.signal });
    expect(await control({ deploymentId: 'demo', slot: 1, action: 'restart' })).toMatchObject({ outcome: 'denied', reason: 'disposed' });
    expect(subject.runs).toHaveLength(0);
  });

  it('never restarts a slot that may have an active delivery', async () => {
    const { repository } = await loaded({ controls: grant(['restart']) });
    for (const state of [running, 'LoadState=loaded\nActiveState=activating\nSubState=start\n', 'LoadState=loaded\nActiveState=deactivating\nSubState=stop\n', 'LoadState=not-found\nActiveState=inactive\nSubState=dead\n']) {
      const subject = port({ show: () => state });
      expect(await createServiceControl({ repository, port: subject.port })({ deploymentId: 'demo', slot: 1, action: 'restart' }))
        .toMatchObject({ outcome: 'denied', reason: 'active_delivery' });
      expect(subject.runs).toHaveLength(0);
    }
    // Unreadable state is refused rather than assumed safe.
    const unknown = port({ show: () => { throw new Error('process_failed'); } });
    expect(await createServiceControl({ repository, port: unknown.port })({ deploymentId: 'demo', slot: 1, action: 'restart' }))
      .toMatchObject({ outcome: 'denied', reason: 'observe_failed' });
    expect(unknown.runs).toHaveLength(0);
    // An idle or failed slot may restart through the operator's own lifecycle command.
    for (const state of [idle, failed]) {
      const subject = port({ show: () => state });
      expect(await createServiceControl({ repository, port: subject.port })({ deploymentId: 'demo', slot: 1, action: 'restart' }))
        .toMatchObject({ outcome: 'succeeded' });
      expect(subject.runs).toHaveLength(1);
    }
  });

  it('serializes conflicting operations per deployment without duplicating them', async () => {
    const { repository } = await loaded({ controls: grant(['start', 'stop']) });
    let release!: (run: ControlRun) => void;
    const runs: string[][] = [];
    const subject: ControlPort = {
      now: () => new Date('2026-11-21T00:00:00.000Z'),
      run: vi.fn((tokens: readonly string[]) => { runs.push([...tokens]); return new Promise<ControlRun>(resolve => { release = resolve; }); }),
      show: vi.fn(async () => idle),
    };
    const control = createServiceControl({ repository, port: subject });
    const first = control({ deploymentId: 'demo', slot: 1, action: 'start' });
    const second = await control({ deploymentId: 'demo', slot: 1, action: 'stop' });
    expect(second).toMatchObject({ outcome: 'pending', reason: 'busy', observed: null, finishedAt: null });
    expect(runs).toHaveLength(1);
    release({ state: 'exited', code: 0 });
    expect(await first).toMatchObject({ outcome: 'succeeded' });
    // The deployment is free again, so a later explicit action is not blocked.
    const third = control({ deploymentId: 'demo', slot: 1, action: 'stop' });
    await Promise.resolve(); await Promise.resolve();
    expect(runs).toHaveLength(2);
    release({ state: 'exited', code: 0 });
    expect(await third).toMatchObject({ outcome: 'succeeded' });
  });

  it('never reports unobserved success and never retries an uncertain mutation', async () => {
    const { repository } = await loaded({ controls: grant(['start']) });
    const cases: Array<[() => ControlRun, () => string, string, string]> = [
      [() => ({ state: 'exited', code: 0 }), () => idle, 'succeeded', ''],
      [() => ({ state: 'exited', code: 0 }), () => { throw new Error('read_failed'); }, 'unknown', 'observe_failed'],
      [() => ({ state: 'timeout' }), () => idle, 'unknown', 'process_timeout'],
      [() => ({ state: 'exited', code: 3 }), () => idle, 'failed', 'process_failed'],
      [() => ({ state: 'unavailable' }), () => idle, 'failed', 'process_failed'],
      [() => ({ state: 'limited' }), () => idle, 'failed', 'process_limit'],
    ];
    for (const [run, show, outcome, reason] of cases) {
      const subject = port({ run, show });
      const result = await createServiceControl({ repository, port: subject.port })({ deploymentId: 'demo', slot: 1, action: 'start' });
      expect(result.outcome, outcome + '/' + reason).toBe(outcome);
      expect(result.reason).toBe(reason === '' ? null : reason);
      // Exactly one submission: a timeout or a failed read is never retried here.
      expect(subject.runs).toHaveLength(1);
    }
  });

  it('denies lifecycle actions on discovered deployments at the registered RPC', async () => {
    const f = await setup(); discoveryHost(f.entry);
    let handler!: (input: unknown) => Promise<unknown>;
    cleanups.push(contribute({ handle: (contract: unknown, fn: typeof handler) => { if (contract === servicesControl) handler = fn; } } as unknown as PluginServerContext));
    const read = vi.spyOn(ReadPorts.prototype, 'process');
    const result = servicesControl.output.parse(await handler({ deploymentId: 'demo', slot: 2, action: 'start' }));
    expect(result).toMatchObject({ outcome: 'denied', reason: 'action_not_approved' });
    expect(read).not.toHaveBeenCalled();
  });

  it('accepts only a deployment, an approved slot and an approved action from a caller', () => {
    expect(servicesControl.input.parse({ deploymentId: 'demo', slot: 1, action: 'restart' })).toEqual({ deploymentId: 'demo', slot: 1, action: 'restart' });
    for (const input of [
      { deploymentId: 'demo', slot: 1, action: 'reload' },
      { deploymentId: 'demo', slot: 6, action: 'start' },
      { deploymentId: 'demo', slot: 0, action: 'start' },
      { deploymentId: 'demo', slot: 1, action: 'start', unit: 'orbi-demo@9.service' },
      { deploymentId: 'demo', slot: 1, action: 'start', command: ['systemctl', 'restart'] },
      { deploymentId: 'Demo', slot: 1, action: 'start' },
      { deploymentId: 'demo', action: 'start' },
    ]) expect(() => servicesControl.input.parse(input), JSON.stringify(input)).toThrow();
  });
});

describe('bounded mutation execution', () => {
  it('runs the exact operator argv without a shell and returns only the exit fact', async () => {
    const ok = await executeControl([process.execPath, '-e', 'process.exit(0)', 'orbi-demo@1.service']);
    expect(ok).toEqual({ state: 'exited', code: 0 });
    const failedRun = await executeControl([process.execPath, '-e', 'process.exit(7)', 'orbi-demo@1.service']);
    expect(failedRun).toEqual({ state: 'exited', code: 7 });
    // Shell metacharacters are inert: they are separate argv tokens, not a command line.
    const literal = await executeControl([process.execPath, '-e', 'process.exit(0)', '; rm -rf /tmp/orbi-should-never-run $HOME `id`']);
    expect(literal).toEqual({ state: 'exited', code: 0 });
    expect(Object.keys(ok).sort()).toEqual(['code', 'state']);
  });

  it('bounds an unresponsive lifecycle command and reports it without proof of cancellation', async () => {
    const started = Date.now();
    const run = await executeControl([process.execPath, '-e', 'setTimeout(()=>{}, 30000)'], 200);
    expect(run).toEqual({ state: 'timeout' });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('reports a start failure as unavailable and refuses an unbounded ceiling', async () => {
    expect(await executeControl(['/nonexistent/orbi-lifecycle', 'start'])).toEqual({ state: 'unavailable' });
    expect(await executeControl([process.execPath, '-e', 'process.exit(0)'], 0)).toEqual({ state: 'limited' });
    expect(await executeControl([process.execPath, '-e', 'process.exit(0)'], 20000)).toEqual({ state: 'limited' });
    expect(await executeControl([])).toEqual({ state: 'limited' });
  });
});
