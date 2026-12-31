import { describe, expect, it } from 'vitest';
import { serviceHealth } from '../client/copy';
import { runtimeComplete, serviceState } from '../shared/service-state';
import { InventoryGroup } from '../shared/services';

type Fact = [id: string, active: string | null, sub?: string, load?: string];
const group = (facts: Fact[]) => InventoryGroup.parse({
  notSetUp: false, label: 'orbi-app', kind: 'runner-family', association: 'unmatched', deploymentId: null,
  units: facts.map(([id, activeState, subState = 'dead', loadState = 'loaded']) => ({
    ...(id.includes('-insights') && { auxiliary: true }), id, kind: id.endsWith('.timer') ? 'timer' : 'service',
    runtime: activeState && { loadState, activeState, subState }, unitFileState: activeState ? 'enabled' : 'disabled',
  })),
});
const worker = (active: string | null, sub?: string, load?: string): Fact => ['orbi-app@1.service', active, sub, load];
const timer = (active: string | null, sub?: string, load?: string): Fact => ['orbi-app@1.timer', active, sub, load];
const waiting = timer('active', 'waiting');

describe('serviceState', () => {
  it.each<[string, Fact[], string]>([
    ['an active worker', [worker('active', 'running'), waiting], 'running'],
    ['a draining worker with its timer off', [worker('deactivating', 'stop'), timer(null)], 'running'],
    ['a starting worker', [worker('activating', 'start-pre'), waiting], 'running'],
    ['a refreshing worker', [worker('refreshing', 'reload')], 'running'],
    ['an unnumbered active worker', [['orbi-app.service', 'active', 'running']], 'running'],
    ['a worker that outlived its unit file', [worker('active', 'running', 'not-found')], 'running'],
    ['a failed worker that is still scheduled', [worker('failed', 'failed'), waiting], 'failed'],
    ['a failed timer', [worker('inactive'), timer('failed', 'failed')], 'failed'],
    ['a worker between scheduled checks', [worker('inactive'), waiting], 'idle'],
    ['a failed insights job beside an active schedule', [['orbi-app-insights@1.service', 'failed', 'failed'], worker('inactive'), waiting], 'idle'],
    ['a schedule that exists only as a disabled unit file', [timer(null)], 'stopped'],
    ['installed templates only', [['orbi-app@.service', null], ['orbi-app@.timer', null]], 'stopped'],
    ['an active insights schedule only', [['orbi-app-insights@1.timer', 'active', 'waiting'], worker('inactive')], 'stopped'],
    ['a missing unit', [worker('inactive', 'dead', 'not-found')], 'unknown'],
    ['an unrecognized activity', [worker('unknown', 'unknown')], 'unknown'],
    ['maintenance', [worker('maintenance', 'unknown')], 'unknown'],
  ])('reads %s', (_, facts, state) => {
    expect(serviceState(group(facts), true)).toEqual({ state, interrupted: false });
  });

  it('reads a failed worker whose schedule is off as an interrupted stop', () => {
    const stopped = group([worker('failed', 'failed'), timer(null)]);
    expect(serviceState(stopped, true)).toEqual({ state: 'stopped', interrupted: true });
    expect(serviceHealth(stopped, true)).toMatchObject({ badge: { text: 'Stopped' }, summary: 'Stopped · last run was interrupted', failure: null });
  });

  it('claims a stop only from a complete runtime read', () => {
    expect(serviceState(group([timer(null)]), false).state).toBe('unknown');
    expect(serviceState(group([worker('failed', 'failed'), timer(null)]), false).state).toBe('unknown');
    const source = (state: 'complete' | 'partial') => ({ source: 'runtime' as const, state, observedAt: '2026-12-23T00:00:00.000Z', problems: [] });
    expect([[source('complete')], [source('partial')], []].map(sources => runtimeComplete({ sources }))).toEqual([true, false, false]);
  });

  it('names a broken slot beside a working one', () => {
    const mixed = serviceHealth(group([worker('failed', 'failed'), waiting, ['orbi-app@2.service', 'active', 'running']]), true);
    expect(mixed).toMatchObject({ badge: { text: 'Running' }, failure: 'Slot 1 · Worker failed', rank: 1 });
  });
});
