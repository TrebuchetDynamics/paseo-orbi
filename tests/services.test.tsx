import { runtimeComplete, serviceState } from '../shared/service-state';
import './helpers/host';
import { host } from './helpers/host';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { Shell } from '../client/shell';
import { formatLocalTime } from '../client/time';
import type { DeploymentCatalog } from '../shared/common';
import { servicesInventory, type InventoryGroup, type InventoryUnit, type ServiceInventory } from '../shared/services';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const stamp = '2026-11-19T18:00:00.000Z';
// Expected text is built through the formatter, so these screens are asserted in
// whatever time zone the test machine runs in.
const localStamp = formatLocalTime(stamp);
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  host.hosts.splice(1);
  host.hosts[0] = { serverId: 'host-a', label: 'Host A', status: 'online' };
  vi.useRealTimers();
});
const unit = (id: string, kind: InventoryUnit['kind'], activeState: string | null, subState: string | null, loadState = 'loaded'): InventoryUnit =>
  ({ id, kind, runtime: activeState === null ? null : { loadState, activeState, subState }, unitFileState: 'enabled' } as InventoryUnit);
const family = (label: string, association: InventoryGroup['association'], deploymentId: string | null, units: InventoryUnit[]): InventoryGroup =>
  ({ notSetUp: false, label, kind: 'runner-family', association, deploymentId, units });
const inventory = (value: Pick<ServiceInventory, 'state'> & Partial<ServiceInventory>): ServiceInventory => servicesInventory.output.parse({
  observedAt: stamp, sources: [
    { source: 'runtime', state: 'complete', observedAt: stamp, problems: [] },
    { source: 'installed', state: 'complete', observedAt: stamp, problems: [] },
  ], problems: [], groups: [], ...value,
});
const hostA = inventory({ state: 'complete', groups: [
  family('orbi', 'unmatched', null, [unit('orbi@1.service', 'service', 'failed', 'failed'), unit('orbi@1.timer', 'timer', 'active', 'waiting'), unit('orbi@2.service', 'service', 'active', 'running')]),
  family('orbi-demo', 'matched', 'demo', [unit('orbi-demo@1.service', 'service', 'inactive', 'dead'), unit('orbi-demo@1.timer', 'timer', 'active', 'waiting')]),
  family('orbi-aux', 'unmatched', null, [unit('orbi-aux@.service', 'service', null, null)]),
  family('orbi-core', 'unmatched', null, [unit('orbi-core@1.service', 'service', 'activating', 'start')]),
  family('orbi-clash', 'ambiguous', null, [unit('orbi-clash@1.service', 'service', 'active', 'exited')]),
] });
const hostB = inventory({ state: 'complete', groups: [family('orbi', 'unmatched', null, [unit('orbi@1.service', 'service', 'active', 'running')])] });
function mockServices(snapshot: ServiceInventory) {
  host.readInventory.mockResolvedValue(snapshot);
  host.readBoard.mockResolvedValue({ observedAt: stamp, problems: [],
    state: snapshot.state === 'complete' ? 'available' : snapshot.state === 'partial' ? 'partial' : 'unavailable',
    services: snapshot.groups.map(group => ({ group: group.label, label: group.label, deploymentId: group.deploymentId,
      setup: group.notSetUp ? 'missing' : 'ok', ...serviceState(group, runtimeComplete(snapshot)) })),
  });
}
const demo: DeploymentCatalog['entries'][number] = { id: 'demo', label: 'Demo', repo: 'Example/project', adapter: 'orbi-0.7.41-release', status: 'available', problems: [], capacity: 2, helperInstalled: true };
const second = { ...demo, id: 'second', label: 'Second', repo: 'Other/repository' };
const catalog = (entries: DeploymentCatalog['entries']): DeploymentCatalog => ({ state: 'configured', problems: [], entries });
const openAgent = vi.fn();
const props = (id = 'host-a'): PluginScreenProps => ({ navigation: { openAgent, openWorkspace: vi.fn() }, theme: { colors: { surface0: '#111', surface1: '#222', surface2: '#2a2a2a', border: '#555', foreground: '#eee', foregroundMuted: '#aaa', accent: '#abc', accentForeground: '#000', statusSuccess: '#0f0', statusWarning: '#ff0', statusDanger: '#f00' } }, host: { id, label: host.hosts.find(item => item.serverId === id)?.label ?? (id === 'host-a' ? 'Host A' : 'Host B') }, layout: { compact: true, platform: 'ios' }, params: {} } as PluginScreenProps);
beforeEach(() => {
  host.listSessions.mockResolvedValue({ sessions: [], choices: [] });
  host.readOverview.mockReset();
  host.readBoard.mockReset().mockResolvedValue({ observedAt: stamp, state: 'available', problems: [], services: [] });
  host.readWork.mockResolvedValue({ state: 'available', observedAt: stamp, problems: [], work: [] });
  host.readConfig.mockReset().mockResolvedValue({ keys: {} });
  host.readControl.mockReset();
  host.jobs.mockReset().mockResolvedValue([]);
  host.readCatalog.mockReset().mockResolvedValue(catalog([demo]));
  host.readInventory.mockReset().mockResolvedValue(inventory({ state: 'off' }));
  host.readFleet.mockReset().mockResolvedValue({ state: 'available', observedAt: stamp, lastSuccessfulAt: stamp, problems: [] });
  for (const read of [host.readIssues, host.readIssue, host.readRuns, host.readRun, host.readBlockers, host.readBlocker]) read.mockClear();
});
const settle = async () => { for (let n = 0; n < 3; n++) await act(async () => { await vi.advanceTimersByTimeAsync(2); }); };
// The Services screen is its own route: no Work, no Configured repositories.
async function render(params: PluginScreenProps['params'] = {}, route = 'services') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cleanups.push(() => client.clear());
  const openScreen = vi.fn(({ screenId, params: next }) => {
    if (screenId === 'services') renderer.update(tree('host-a', screenId, next ?? {}));
  });
  const tree = (id = 'host-a', nextRoute = route, next = params) => <QueryClientProvider client={client}><Shell {...props(id)} params={next} route={nextRoute} openScreen={openScreen} /></QueryClientProvider>;
  let renderer!: ReactTestRenderer;
  vi.useFakeTimers(); vi.setSystemTime(new Date(stamp));
  await act(async () => { renderer = create(tree()); });
  cleanups.push(async () => { await act(async () => renderer.unmount()); });
  await settle();
  const press = async (label: string) => { await act(async () => renderer.root.find(node => !!node.props.onPress && (node.props.accessibilityLabel === label || node.props.testID === `orbi-family-${label}`)).props.onPress()); await settle(); };
  const switchTo = async (id: string, nextRoute = route, next = params) => { await act(async () => renderer.update(tree(id, nextRoute, next))); await settle(); };
  return { renderer, client, press, switchTo, openScreen, back: () => switchTo('host-a', 'services', {}) };
}
const text = (renderer: ReactTestRenderer) => renderer.root.findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
const row = (renderer: ReactTestRenderer, label: string) => renderer.root.findByProps({ testID: `orbi-family-${label}` });
const rowPage = (renderer: ReactTestRenderer, label: string) => row(renderer, label).findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
const repositoryActions = (renderer: ReactTestRenderer) => renderer.root.findAll(node => typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith('View repository'));
const detailRows = (renderer: ReactTestRenderer) => renderer.root.findAll(node => node.props.accessibilityRole === 'button' && typeof node.props.testID === 'string' && node.props.testID.startsWith('orbi-family-'));

describe('Services screen without accordions', () => {
  it('lists each runner once without reading raw units or showing slot diagnostics', async () => {
    mockServices(hostA);
    const { renderer } = await render();
    expect(detailRows(renderer).map(node => node.props.testID)).toEqual([
      'orbi-family-orbi', 'orbi-family-orbi-clash', 'orbi-family-orbi-core', 'orbi-family-orbi-demo', 'orbi-family-orbi-aux',
    ]);
    expect(text(renderer)).toContain('3 running · 1 idle · 1 stopped');
    expect(text(renderer)).not.toMatch(/Slot |Timer |@1.service/);
    expect(host.readInventory).not.toHaveBeenCalled();
    expect(host.readBoard).toHaveBeenCalledTimes(1);
  });

  it('pairs exact numeric slots and separates raw unit data and states on the diagnostic view', async () => {
    mockServices(inventory({ state: 'complete', groups: [family('orbi', 'unmatched', null, [
      unit('orbi@10.timer', 'timer', 'active', 'waiting'), unit('orbi@1.timer', 'timer', 'active', 'waiting'),
      unit('orbi@1.service', 'service', 'inactive', 'dead'), unit('orbi@2.service', 'service', 'active', 'exited'),
      unit('orbi@3.service', 'service', null, null), unit('orbi@01.service', 'service', 'activating', 'start'),
      unit('orbi@4.service', 'service', 'active', 'running'), unit('orbi@4.timer', 'timer', 'failed', 'failed'),
      unit('orbi@.service', 'service', null, null),
    ])] }));
    const { back, renderer, press } = await render();
    expect(rowPage(renderer, 'orbi')).toContain('Running');
    expect(rowPage(renderer, 'orbi')).not.toContain('Timer waiting');
    const reads = host.readInventory.mock.calls.length;
    await press('orbi');
    // The row's list is replaced by the separate host-scoped diagnostic view.
    expect(renderer.root.findAllByProps({ testID: 'orbi-board' })).toHaveLength(0);
    expect(renderer.root.findByProps({ testID: 'orbi-service-details-heading' }).props.children).toBe('orbi');
    expect(renderer.root.findByProps({ testID: 'orbi-service-details-heading' }).props.accessibilityRole).toBe('header');
    // Opening details reads inventory but performs no control action.
    expect(host.readInventory.mock.calls.length).toBe(reads + 1);
    expect(host.readControl).not.toHaveBeenCalled();
    expect(text(renderer)).toContain('Slot 3 · Worker not observed · Timer not observed');
    expect(text(renderer)).toContain('Slot 4 · Timer failed');
    expect(text(renderer)).not.toContain('Slot 1 · Worker idle');
    await press('Slots (6)');
    const details = text(renderer);
    expect(details).toContain('Slot 1 · Worker idle · Timer waiting');
    expect(details).toContain('Slot 2 · Worker active/exited · Timer not observed');
    expect(details).toContain('Slot 3 · Worker not observed · Timer not observed');
    expect(details).toContain('Slot 4 · Worker running · Timer failed');
    expect(details.indexOf('Slot 4 · Worker running · Timer failed')).toBeGreaterThan(details.indexOf('Slot 1 · Worker idle · Timer waiting'));
    expect(details).toContain('Slot 01 · Worker activating/start · Timer not observed');
    expect(details).toContain('Slot 10 · Worker not observed · Timer waiting');
    expect(details).not.toContain('Unit activity does not establish issue delivery');
    // Raw unit records and the full association context need the disclosure.
    expect(details).not.toContain('orbi@.service');
    expect(details).not.toContain('Discovery is not authority');
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-units' })).toHaveLength(0);
    await press('Diagnostics');
    expect(host.readInventory.mock.calls.length).toBe(reads + 1);
    const raw = text(renderer);
    expect(raw).toContain('orbi@.service: runtime not observed; unit file enabled (template, not a running service)');
    expect(raw).not.toContain('Discovery is not authority');
    // Back returns to the same list, with the same rows and order.
    await back();
    expect(renderer.root.findAllByProps({ testID: 'orbi-board' })).toHaveLength(1);
    expect(detailRows(renderer).map(node => node.props.testID)).toEqual(['orbi-family-orbi']);
    expect(rowPage(renderer, 'orbi')).not.toContain('orbi@');
  });

  it('names the worker and the timer in each slot and explains both once behind the diagnostics disclosure', async () => {
    mockServices(inventory({ state: 'complete', groups: [family('orbi', 'unmatched', null, [
      unit('orbi@3.service', 'service', 'failed', 'failed'),
      unit('orbi@1.service', 'service', 'inactive', 'dead'), unit('orbi@1.timer', 'timer', 'active', 'waiting'),
    ])] }));
    const { renderer, press } = await render();
    await press('orbi');
    await press('Slots (2)');
    const details = text(renderer);
    expect(details).toContain('Slot 3 · Worker failed · Timer not observed');
    expect(details).toContain('Slot 1 · Worker idle · Timer waiting');
    expect(details.indexOf('Slot 3 · Worker failed · Timer not observed')).toBeGreaterThan(details.indexOf('Slot 1 · Worker idle · Timer waiting'));
    // The slot explanation is not part of the default detail view.
    expect(details).not.toContain('The timer schedules a check.');
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-slot-explanation' })).toHaveLength(0);
    await press('Diagnostics');
    // One explanation for the list, never once per slot summary.
    const explanation = renderer.root.findAllByProps({ testID: 'orbi-service-slot-explanation' });
    expect(explanation).toHaveLength(1);
    expect(explanation[0].props.children).toBe('The timer schedules a check. The worker runs it. They are two parts of the same slot, not two workers.');
    expect(text(renderer).match(/The timer schedules a check\./g)).toHaveLength(1);
    // Waiting is a timer fact only: it never claims a queued issue or a second worker.
    expect(text(renderer)).not.toContain('Unit activity does not establish issue delivery');
    expect(text(renderer)).not.toMatch(/queued|two workers run/i);
  });

  it('changes only the worker fact when an idle worker starts and the timer keeps waiting', async () => {
    const group = (worker: [string, string]) => inventory({ state: 'complete', groups: [family('orbi', 'unmatched', null, [
      unit('orbi@1.service', 'service', ...worker), unit('orbi@1.timer', 'timer', 'active', 'waiting'),
    ])] });
    mockServices(group(['inactive', 'dead']));
    const { renderer, press } = await render();
    await press('orbi');
    expect(text(renderer)).toContain('Worker idle · Timer waiting');
    mockServices(group(['active', 'running']));
    await act(async () => { await vi.advanceTimersByTimeAsync(31000); }); await settle();
    const details = text(renderer);
    expect(details).toContain('Worker running · Timer waiting');
    expect(details).not.toContain('Worker idle');
    expect(details).toContain('Timer waiting');
  });

  it('keeps an unobserved, transitional or unreadable worker named as the worker instead of claiming it stopped', async () => {
    mockServices(inventory({ state: 'complete', groups: [family('orbi', 'unmatched', null, [
      unit('orbi@1.service', 'service', null, null),
      unit('orbi@2.service', 'service', 'active', 'exited'),
      unit('orbi@3.service', 'service', 'inactive', 'dead', 'error'),
      unit('orbi@4.timer', 'timer', 'active', 'waiting'),
    ])] }));
    const { renderer, press } = await render();
    await press('orbi');
    await press('Slots (4)');
    const details = text(renderer);
    expect(details).toContain('Slot 1 · Worker not observed · Timer not observed');
    expect(details).toContain('Slot 2 · Worker active/exited · Timer not observed');
    expect(details).toContain('Slot 3 · Worker load error · inactive/dead · Timer not observed');
    expect(details).toContain('Slot 4 · Worker not observed · Timer waiting');
    expect(details).not.toMatch(/Worker (?:stopped|not running)/i);
    expect(details).not.toMatch(/Idle/);
  });

  it('adds no slot explanation when the group has no numeric slot', async () => {
    mockServices(inventory({ state: 'complete', groups: [family('orbi', 'unmatched', null, [
      unit('orbi@.service', 'service', null, null),
    ])] }));
    const { renderer, press } = await render();
    await press('orbi');
    await press('Diagnostics');
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-slot-explanation' })).toHaveLength(0);
    expect(text(renderer)).not.toContain('The timer schedules a check.');
    expect(text(renderer)).toContain('orbi@.service: runtime not observed');
  });

  it('does not infer absent counterparts from partial inventory and retains partial evidence as a success', async () => {
    mockServices(inventory({ state: 'partial', groups: [family('orbi', 'unmatched', null, [
      unit('orbi@1.service', 'service', 'inactive', 'dead'), unit('orbi@2.timer', 'timer', 'active', 'waiting'),
    ])], problems: [{ source: 'runtime', code: 'row_limit' }] }));
    const { back, renderer, press, client } = await render();
    expect(text(renderer)).toContain('Partial · units may be missing.');
    await press('orbi');
    await press('Slots (2)');
    const details = text(renderer);
    expect(details).toContain('Slot 1 · Worker idle · Timer not observed');
    expect(details).toContain('Slot 2 · Worker not observed · Timer waiting');
    expect(details).not.toMatch(/missing|not found/);
    expect(client.getQueryData(['paseo-orbi', 'host-a', 'host', 'services.inventory'])).toMatchObject({ state: 'partial', lastSuccessfulAt: stamp });
    host.readInventory.mockRejectedValue(new Error('failed'));
    await act(async () => { await vi.advanceTimersByTimeAsync(31000); }); await settle();
    // The diagnostic view labels retained raw data with its last successful time.
    expect(text(renderer)).toContain(`Last seen ${localStamp}. Current activity unknown.`);
  });

  it.each(['not-found', 'error', 'unknown'])('never labels %s load as Idle at row or slot level', async loadState => {
    mockServices(inventory({ state: 'complete', groups: [family('orbi', 'unmatched', null, [
      unit('orbi@1.service', 'service', 'inactive', 'dead', loadState), unit('orbi@1.timer', 'timer', 'inactive', 'dead', loadState),
    ])] }));
    const { renderer, press } = await render();
    expect(rowPage(renderer, 'orbi')).toContain('Unknown');
    expect(rowPage(renderer, 'orbi')).not.toMatch(/Idle|Stopped/);
    await press('orbi');
    expect(text(renderer)).not.toMatch(/Idle|Timer idle/);
    expect(text(renderer)).toContain(loadState === 'not-found' ? 'Worker not found · Timer not found' : `Worker load ${loadState} · inactive/dead`);
  });

  it('resolves final mixed raw/short display-name collisions to exact family labels', async () => {
    const labels = ['orbi-12345678', 'orbi-orbi-12345678-12345678'];
    mockServices(inventory({ state: 'complete', groups: labels.map(label => family(label, 'unmatched', null, [unit(`${label}@1.service`, 'service', 'inactive', 'dead')])) }));
    const { renderer } = await render();
    for (const label of labels) {
      expect(rowPage(renderer, label)).toContain('Stopped');
    }
    expect(repositoryActions(renderer)).toHaveLength(0);
  });

  it('resolves a details label that left the evidence honestly instead of trusting it', async () => {
    mockServices(hostA);
    const { back, renderer, press } = await render();
    await press('orbi-demo');
    expect(text(renderer)).toContain('Example/project');
    // The selected host's next observation no longer contains that family.
    mockServices(inventory({ state: 'complete', groups: hostA.groups.filter(group => group.label !== 'orbi-demo') }));
    await act(async () => { await vi.advanceTimersByTimeAsync(31000); }); await settle();
    const missing = renderer.root.findByProps({ testID: 'orbi-service-details-missing' });
    expect(missing.props.children).toContain('not in the current host evidence');
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-units' })).toHaveLength(0);
    expect(text(renderer)).not.toContain('orbi-demo@1.service');
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Stop' })).toHaveLength(0);
    // Back returns to the surviving list without the removed family.
    await back();
    expect(detailRows(renderer).map(node => node.props.testID)).toEqual(['orbi-family-orbi', 'orbi-family-orbi-clash', 'orbi-family-orbi-core', 'orbi-family-orbi-aux']);
  });

  it('shortens only known prefixes for display, disambiguates slug collisions and never invents repository links', async () => {
    const labels = ['orbi-short-trunc-1234abcd', 'orbi-same-1234abcd', 'orbi-same-9876abcd'];
    mockServices(inventory({ state: 'complete', groups: labels.map(label => family(label, 'unmatched', null, [unit(`${label}@1.service`, 'service', 'inactive', 'dead')])) }));
    const { renderer, press } = await render();
    for (const label of labels) expect(rowPage(renderer, label)).toContain(`${label} · Stopped`);
    await press(labels[0]);
    expect(text(renderer)).toContain('short-trunc');
    expect(text(renderer)).not.toContain(labels[0]);
    await press('Diagnostics');
    expect(text(renderer)).toContain(labels[0]);
  });

  it('keeps the selected details host-scoped and resets selection and setup on host switch', async () => {
    mockServices(hostA);
    const { renderer, press, switchTo } = await render();
    await press('orbi-demo');
    await press('Diagnostics');
    expect(text(renderer)).toContain('orbi-demo@1.service');
    host.hosts.push({ serverId: 'host-b', label: 'Host B', status: 'online' });
    mockServices(hostB);
    await switchTo('host-b');
    // A host switch shows the new host's list, never the previous host's detail.
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-details' })).toHaveLength(0);
    expect(renderer.root.findByProps({ testID: 'orbi-board' })).toBeDefined();
    expect(rowPage(renderer, 'orbi')).toContain('Running');
    expect(text(renderer)).not.toContain('Example/project');
    expect(text(renderer)).not.toContain('orbi-demo@1.service');
    await switchTo('host-a');
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-details' })).toHaveLength(0);
    expect(renderer.root.findByProps({ testID: 'orbi-board' })).toBeDefined();
  });

  it('resolves the same service link on the new host without carrying over expanded slots', async () => {
    mockServices(hostA);
    const { renderer, press, switchTo } = await render({ service: 'orbi' });
    await press('Slots (2)');
    host.hosts.push({ serverId: 'host-b', label: 'Host B', status: 'online' });
    mockServices(hostB);
    await switchTo('host-b');
    await press('Slots (1)');
    expect(text(renderer)).toContain('Slot 1 · Worker running');
    expect(text(renderer)).not.toContain('Worker failed');
  });

  it('keeps a cancelled pending host-A result out of host B with the same family and slot', async () => {
    let finishA!: (value: ServiceInventory) => void;
    host.readBoard.mockImplementationOnce(() => new Promise(resolve => { finishA = resolve as typeof finishA; }));
    mockServices(hostB);
    const { renderer, client, switchTo } = await render();
    expect(text(renderer)).toContain('Reading services…');
    host.hosts.push({ serverId: 'host-b', label: 'Host B', status: 'online' });
    await switchTo('host-b');
    expect(renderer.root.findByProps({ testID: 'orbi-board' })).toBeDefined();
    expect(rowPage(renderer, 'orbi')).toContain('Running');
    await act(async () => finishA(hostA)); await settle();
    expect(text(renderer)).not.toContain('Failed');
    expect(client.getQueryData(['paseo-orbi', 'host-a', 'host', 'services.board'])).toBeUndefined();
  });
});

describe('service details lead with the service and slot status', () => {
  // The phone-sized (compact) detail view the issue describes: one unlinked
  // synthetic family with an idle worker and a waiting timer.
  const unlinked = inventory({ state: 'complete', groups: [family('orbi-unclaimed', 'unmatched', null, [
    unit('orbi-unclaimed@1.service', 'service', 'inactive', 'dead'),
    unit('orbi-unclaimed@1.timer', 'timer', 'active', 'waiting'),
  ])] });
  const explanationCopy = 'The timer schedules a check. The worker runs it. They are two parts of the same slot, not two workers.';
  const association = (renderer: ReactTestRenderer) => renderer.root.findByProps({ testID: 'orbi-service-association' });
  const diagnosticsToggle = (renderer: ReactTestRenderer) => renderer.root.findByProps({ accessibilityLabel: 'Diagnostics' });

  it('leads with the service name and slot status, keeps setup and raw units out, and reveals diagnostics on request', async () => {
    mockServices(unlinked);
    const { renderer, press } = await render();
    const catalogReads = host.readCatalog.mock.calls.length;
    const inventoryReads = host.readInventory.mock.calls.length;
    await press('orbi-unclaimed');
    const page = text(renderer);
    // Name and the health summary come before the association note.
    expect(page.indexOf('orbi-unclaimed')).toBeLessThan(page.indexOf('Worker idle · Timer waiting'));
    expect(page.indexOf('Worker idle · Timer waiting')).toBeLessThan(page.indexOf('No repository linked. Issue and run details aren\'t available for this service.'));
    expect(association(renderer).props.children).toBe('No repository linked. Issue and run details aren\'t available for this service.');
    expect(page).not.toContain('Unit activity does not establish issue delivery');
    // Neither the shared repository notice and guide nor raw unit records occupy
    // the default detail view.
    expect(renderer.root.findAllByProps({ testID: 'orbi-setup' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Setup guide' })).toHaveLength(0);
    expect(page).not.toContain('Repositories aren’t linked.');
    expect(page).not.toContain('orbi-unclaimed@1.service');
    expect(page).not.toContain('load loaded');
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-units' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-diagnostics' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Back to Services' })).toHaveLength(0);
    expect(diagnosticsToggle(renderer).props)
      .toMatchObject({ accessibilityRole: 'button', accessibilityState: { expanded: false } });
    expect(diagnosticsToggle(renderer).props.style({ pressed: false })).toMatchObject({ minHeight: 44 });
    // One activation reveals the existing #94 explanation, the full association
    // context and the raw records, with no additional read and no mutation.
    await press('Diagnostics');
    const expanded = text(renderer);
    expect(diagnosticsToggle(renderer).props.accessibilityState.expanded).toBe(true);
    expect(expanded).toContain(explanationCopy);
    expect(expanded).toContain('Discovered on this host only; no configured deployment claims this unit name');
    expect(expanded).not.toContain('Raw unit data follows.');
    expect(expanded).toContain('orbi-unclaimed@1.service: inactive/dead, load loaded');
    expect(expanded).toContain('orbi-unclaimed@1.timer: active/waiting, load loaded');
    expect(host.readInventory.mock.calls.length).toBe(inventoryReads + 1);
    expect(host.readCatalog.mock.calls.length).toBe(catalogReads);
    expect(host.readControl).not.toHaveBeenCalled();
    // Closing it returns to the leading facts only.
    await press('Diagnostics');
    expect(diagnosticsToggle(renderer).props.accessibilityState.expanded).toBe(false);
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-units' })).toHaveLength(0);
    expect(text(renderer)).not.toContain(explanationCopy);
  });

  it('publishes No repository linked only when this host catalog was read', async () => {
    mockServices(unlinked);
    host.readCatalog.mockResolvedValue({ state: 'invalid', entries: [], problems: [] });
    const { renderer, press } = await render();
    await press('orbi-unclaimed');
    expect(text(renderer)).not.toContain('No repository linked. Issue and run details aren\'t available for this service.');
    expect(association(renderer).props.children).toBe('Repository link not confirmed: this host’s repository catalog could not be read.');
    // Neither the setup notice nor the guide follows the service onto this view.
    expect(renderer.root.findAllByProps({ testID: 'orbi-setup' })).toHaveLength(0);
    await press('Diagnostics');
    expect(text(renderer)).toContain('could not be read, so no repository link is confirmed');
    expect(text(renderer)).not.toContain('Discovered on this host only');
  });

  it('reports a still-pending catalog read as not yet confirmed instead of failed or unauthorized', async () => {
    mockServices(hostA);
    let finishCatalog!: (value: DeploymentCatalog) => void;
    host.readCatalog.mockImplementation(() => new Promise(resolve => { finishCatalog = resolve as typeof finishCatalog; }));
    const { back, renderer, press } = await render();
    // Inventory arrived first: the matched family has no catalog entry yet and the
    // unmatched family has no confirmed absence. Neither is a catalog failure, and
    // pending evidence unlocks no repository action on the list either.
    expect(repositoryActions(renderer)).toHaveLength(0);
    expect(rowPage(renderer, 'orbi-demo')).not.toContain('Unlinked');
    await press('orbi-demo');
    expect(association(renderer).props.children).toBe('Repository link not yet confirmed: this host’s repository catalog has not been read yet.');
    const page = text(renderer);
    expect(page).not.toContain('not in the current authorized catalog');
    expect(page).not.toContain('restore authorization');
    expect(page).not.toContain('could not be read');
    expect(page).not.toContain('No repository linked. Issue and run details aren\'t available for this service.');
    await press('Diagnostics');
    expect(text(renderer)).toContain('Repository link not yet confirmed: this host’s repository catalog has not been read yet, so no repository link is confirmed');
    await back();
    await press('orbi');
    expect(association(renderer).props.children).toBe('Repository link not yet confirmed: this host’s repository catalog has not been read yet.');
    await back();
    // The same view shows the supported result once the read settles.
    await act(async () => finishCatalog(catalog([demo]))); await settle();
    await press('orbi-demo');
    expect(association(renderer).props.children).toBe('Example/project');
    await back();
    await press('orbi');
    expect(association(renderer).props.children).toBe('No repository linked. Issue and run details aren\'t available for this service.');
  });

  it('settles a failed catalog read as unavailable for a matched family, never absent', async () => {
    mockServices(hostA);
    host.readCatalog.mockRejectedValue(new Error('SECRET'));
    const { renderer, press } = await render();
    // A settled read that confirmed nothing offers no repository action.
    expect(repositoryActions(renderer)).toHaveLength(0);
    expect(rowPage(renderer, 'orbi-demo')).not.toContain('Unlinked');
    await press('orbi-demo');
    expect(association(renderer).props.children).toBe('Repository link not confirmed: this host’s repository catalog could not be read.');
    const page = text(renderer);
    expect(page).not.toContain('not in the current authorized catalog');
    expect(page).not.toContain('Repository link not yet confirmed');
    expect(page).not.toContain('SECRET');
  });

  it('keeps an unlinked claim confirmed only while the catalog read succeeds', async () => {
    mockServices(unlinked);
    host.readCatalog.mockResolvedValue({ state: 'unconfigured', entries: [], problems: [] });
    const { back, renderer, press } = await render();
    await press('orbi-unclaimed');
    expect(association(renderer).props.children).toBe('No repository linked. Issue and run details aren\'t available for this service.');
    await back();
    host.readCatalog.mockRejectedValue(new Error('SECRET'));
    await act(async () => { await vi.advanceTimersByTimeAsync(31000); }); await settle();
    // The shared notice keeps its failed read and retry on the list.
    expect(text(renderer)).toContain('Catalog read failed');
    await press('orbi-unclaimed');
    expect(text(renderer)).not.toContain('No repository linked. Issue and run details aren\'t available for this service.');
    expect(text(renderer)).not.toContain('SECRET');
    expect(renderer.root.findAllByProps({ testID: 'orbi-setup' })).toHaveLength(0);
  });

  it('opens diagnostics closed for every new selection and carries no previous service facts', async () => {
    mockServices(inventory({ state: 'complete', groups: [
      family('orbi-a', 'unmatched', null, [unit('orbi-a@1.service', 'service', 'inactive', 'dead')]),
      family('orbi-b', 'unmatched', null, [unit('orbi-b@1.service', 'service', 'active', 'running')]),
    ] }));
    const { back, renderer, press } = await render();
    await press('orbi-a');
    await press('Diagnostics');
    expect(diagnosticsToggle(renderer).props.accessibilityState.expanded).toBe(true);
    expect(text(renderer)).toContain('orbi-a@1.service: inactive/dead, load loaded');
    await back();
    await press('orbi-b');
    expect(diagnosticsToggle(renderer).props.accessibilityState.expanded).toBe(false);
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-units' })).toHaveLength(0);
    expect(text(renderer)).not.toContain('orbi-a@1.service');
    expect(text(renderer)).toContain('Worker running\nSlot 1 · Timer not observed');
  });

  it('keeps deployment actions and their confirmation beside the leading facts', async () => {
    mockServices(hostA);
    const { renderer, press } = await render();
    await press('orbi-demo');
    expect(text(renderer)).toContain('Demo\nExample/project\nIdle');
    await press('Stop');
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Confirm stop' })).toHaveLength(1);
    await press('Diagnostics');
    expect(host.readControl).not.toHaveBeenCalled();
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Confirm stop' })).toHaveLength(1);
    expect(text(renderer)).toContain('orbi-demo@1.service: inactive/dead, load loaded');
  });
});

describe('service details without numbered slots', () => {
  // The known auxiliary exporter has no @N instance: one observed unit carries
  // the whole group's state, so no slot line can name it.
  const exporter = (activeState: string, subState: string) => inventory({ state: 'complete', groups: [
    { notSetUp: false, label: 'orbi-exporter', kind: 'auxiliary', association: 'unmatched', deploymentId: null,
      units: [unit('orbi-exporter.service', 'service', activeState, subState)] } as InventoryGroup,
  ] });
  const slotted = inventory({ state: 'complete', groups: [family('orbi-unclaimed', 'unmatched', null, [
    unit('orbi-unclaimed@1.service', 'service', 'inactive', 'dead'),
    unit('orbi-unclaimed@1.timer', 'timer', 'active', 'waiting'),
  ])] });

  it('keeps an interrupted service without a numbered slot visible when Details opens with diagnostics closed', async () => {
    mockServices(exporter('failed', 'failed'));
    const { renderer, press } = await render();
    expect(rowPage(renderer, 'orbi-exporter')).toContain('Stopped');
    await press('orbi-exporter');
    const page = text(renderer);
    expect(page).toContain('orbi-exporter');
    expect(page).toContain('Stopped · last run was interrupted');
    expect(page).not.toContain('Unit activity does not establish issue delivery');
    // The status is the list's own derivation: no slot or timer is synthesized
    // and no raw unit record appears before the disclosure.
    expect(page).not.toMatch(/Slot \d/);
    expect(page).not.toContain('orbi-exporter.service');
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-units' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-slot-explanation' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-status' })).toHaveLength(1);
  });

  it('keeps retained-evidence freshness explicit beside that status', async () => {
    mockServices(exporter('failed', 'failed'));
    const { renderer, press } = await render();
    await press('orbi-exporter');
    host.readInventory.mockRejectedValue(new Error('failed'));
    await act(async () => { await vi.advanceTimersByTimeAsync(31000); }); await settle();
    const page = text(renderer);
    expect(page).toContain('Stopped · last run was interrupted');
    expect(page).toContain(`Last seen ${localStamp}. Current activity unknown.`);
  });

  it('shows one summary when the group has numbered slots', async () => {
    mockServices(slotted);
    const { renderer, press } = await render();
    await press('orbi-unclaimed');
    expect(text(renderer)).toContain('Worker idle · Timer waiting');
    expect(renderer.root.findAllByProps({ testID: 'orbi-service-status' })).toHaveLength(1);
  });
});

describe('board evidence and discovery', () => {
  it('does not report a board service missing while its inventory is loading', async () => {
    mockServices(hostA);
    let finishInventory!: (inventory: ServiceInventory) => void;
    host.readInventory.mockReturnValueOnce(new Promise<ServiceInventory>(resolve => { finishInventory = resolve; }));
    const { renderer, press } = await render();
    await press('orbi-demo');
    expect(text(renderer)).toContain('Reading services…');
    expect(text(renderer)).not.toContain('not in the current host evidence');
    finishInventory(hostA);
    await settle();
    expect(renderer.root.findByProps({ testID: 'orbi-service-details-heading' }).props.children).toBe('Demo');
  });

  it('refreshes cached service details on the next visit after a board refresh', async () => {
    mockServices(hostA);
    const { press, back } = await render();
    await press('orbi');
    await back();
    await press('Refresh');
    expect(host.readInventory).toHaveBeenCalledTimes(1);
    await press('orbi');
    expect(host.readInventory).toHaveBeenCalledTimes(2);
  });
  it('keeps last seen rows without a current summary after a failed read, then recovers', async () => {
    mockServices(hostA);
    const { renderer, press } = await render();
    host.readBoard.mockRejectedValueOnce(new Error('SECRET'));
    await press('Refresh');
    expect(text(renderer)).not.toMatch(/SECRET|3 running/);
    for (const group of hostA.groups) expect(rowPage(renderer, group.label)).toContain(`Last seen ${localStamp}`);
    await press('Refresh');
    expect(text(renderer)).toContain('3 running');
    expect(text(renderer)).not.toContain('Last seen');
  });
  it('only claims absence on a current complete board read', async () => {
    host.readBoard.mockRejectedValueOnce(new Error('SECRET'));
    const { renderer, press } = await render();
    expect(text(renderer)).toContain('Services unavailable. Check host access, then Refresh.');
    expect(text(renderer)).not.toMatch(/SECRET|No Orbi units|Reading services/);
    mockServices(inventory({ state: 'partial' }));
    await press('Refresh');
    expect(text(renderer)).toContain('Partial · units may be missing.');
    expect(text(renderer)).not.toContain('No Orbi units');
    mockServices(inventory({ state: 'complete' }));
    await press('Refresh');
    expect(text(renderer)).toContain('No Orbi units found.');
  });
  it('does not read or offer host actions offline', async () => {
    host.hosts[0].status = 'offline';
    const { renderer } = await render();
    expect(renderer.root.findByProps({ accessibilityLabel: 'Refresh' }).props.disabled).toBe(true);
    expect(text(renderer)).toContain('Selected host is offline.');
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Host' })).toHaveLength(0);
    expect(host.readBoard).not.toHaveBeenCalled();
  });

  it.each(['unconfigured', 'invalid'] as const)('keeps %s visible without a setup guide and grants no repository authority', async state => {
    host.readCatalog.mockResolvedValue({ state, entries: [], problems: [] });
    mockServices(hostA);
    const { back, renderer, press } = await render();
    if (state === 'unconfigured') {
      // One notice above the rows; a confirmed unconfigured catalog explains the
      // missing repository detail once instead of repeating the badge on every row.
      expect(text(renderer)).toContain('No Orbi deployments found on Host A.');
    }
    expect(rowPage(renderer, 'orbi-demo')).not.toContain('Unlinked');
    expect(repositoryActions(renderer)).toHaveLength(0);
    await press('orbi-demo');
    // Only a confirmed read may call the deployment absent; an invalid catalog is
    // settled evidence that could not confirm the link.
    expect(text(renderer)).toContain(state === 'unconfigured'
      ? 'not in the current authorized catalog'
      : 'Repository link not confirmed: this host’s repository catalog could not be read.');
    await back();
    for (const read of [host.readFleet, host.readIssues, host.readIssue, host.readRuns, host.readRun, host.readBlockers, host.readBlocker]) expect(read).not.toHaveBeenCalled();
  });

  it('explains a confirmed unconfigured catalog once above the rows and refreshes discovery with inventory', async () => {
    const explanation = 'No Orbi deployments found on Host A.';
    host.readCatalog.mockResolvedValue({ state: 'unconfigured', entries: [], problems: [] });
    mockServices(hostA);
    const { renderer, press } = await render();
    expect(text(renderer).indexOf(explanation)).toBeLessThan(text(renderer).indexOf('orbi · Running'));
    expect(text(renderer)).not.toContain('Setup guide');
    expect(text(renderer).split(explanation)).toHaveLength(2);
    for (const group of hostA.groups) expect(rowPage(renderer, group.label)).not.toContain('Unlinked');
    expect(repositoryActions(renderer)).toHaveLength(0);
    // The one Services refresh also refreshes the catalog.
    expect(renderer.root.findAllByProps({ testID: 'orbi-catalog' }).flatMap(node => node.findAllByProps({ accessibilityLabel: 'Refresh' }))).toHaveLength(0);
    const catalogReads = host.readCatalog.mock.calls.length;
    const inventoryReads = host.readBoard.mock.calls.length;
    await press('Refresh');
    expect(host.readBoard.mock.calls.length).toBe(inventoryReads + 1);
    expect(host.readCatalog.mock.calls.length).toBe(catalogReads + 1);
  });

  it('keeps loading, invalid and offline catalog states distinguishable from unconfigured', async () => {
    const explanation = 'No Orbi deployments found on Host A.';
    let finishCatalog!: (value: DeploymentCatalog) => void;
    host.readCatalog.mockImplementationOnce(() => new Promise(resolve => { finishCatalog = resolve; }));
    mockServices(hostA);
    const { renderer, switchTo } = await render();
    expect(text(renderer)).toContain('Catalog: Loading');
    expect(text(renderer)).not.toContain(explanation);
    expect(text(renderer)).toContain('Loading the selected host catalog.');
    await act(async () => finishCatalog({ state: 'invalid', entries: [], problems: [] })); await settle();
    expect(text(renderer)).toContain('the configured repository catalog is invalid');
    expect(text(renderer)).not.toContain('Catalog: Loading');
    expect(text(renderer)).not.toContain(explanation);
    host.hosts[0].status = 'offline';
    await switchTo('host-a');
    expect(text(renderer)).toContain('Selected host is offline.');
    expect(text(renderer)).not.toContain(explanation);
  });

  it('keeps a failed catalog read visible with its retry and never as unconfigured', async () => {
    const { renderer } = await render();
    host.readCatalog.mockRejectedValue(new Error('SECRET'));
    await act(async () => { await vi.advanceTimersByTimeAsync(31000); }); await settle();
    expect(text(renderer)).toContain('Catalog: Stale');
    expect(text(renderer)).toContain("Refresh failed. Try again.");
    expect(text(renderer)).toContain('Catalog read failed');
    expect(text(renderer)).not.toContain('Repositories aren’t linked.');
    expect(text(renderer)).not.toContain('SECRET');
    const refresh = renderer.root.findByProps({ accessibilityLabel: 'Refresh' });
    expect(refresh.props).toMatchObject({ disabled: false, accessibilityState: { disabled: false, busy: false } });
    host.readCatalog.mockResolvedValue(catalog([demo]));
    await act(async () => refresh.props.onPress()); await settle();
    expect(text(renderer)).not.toContain('Catalog read failed');
    expect(text(renderer)).not.toContain('Catalog: Stale');
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Orbi setup' })).toHaveLength(0);
  });

  it('keeps initial catalog failure visible with retry and refuses repository detail', async () => {
    host.readCatalog.mockRejectedValue(new Error('SECRET'));
    mockServices(hostA);
    const { renderer } = await render();
    expect(text(renderer)).toContain('Catalog: Unavailable');
    expect(text(renderer)).not.toContain('SECRET');
    expect(text(renderer)).not.toContain('Repositories aren’t linked.');
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Refresh' })).toHaveLength(1);
    expect(repositoryActions(renderer)).toHaveLength(0);
    expect(host.readFleet).not.toHaveBeenCalled();
  });

  it('keeps scheduler and per-repository reads off the board while preserving Issues navigation', async () => {
    host.readCatalog.mockResolvedValue(catalog([demo, second]));
    host.readOverview.mockReset();
    const { renderer, press, openScreen, switchTo } = await render({ deploymentId: 'second' }, 'fleet');
    expect(text(renderer)).not.toMatch(/Scheduler:|Timer waiting|Timer failed|▾/);
    expect(host.readOverview).toHaveBeenCalledWith({});
    await press('Issues');
    expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: 'second' } });
    await switchTo('host-a', 'services');
    await act(async () => { await vi.advanceTimersByTimeAsync(61000); }); await settle();
    expect(host.readOverview).toHaveBeenCalledTimes(3);
    for (const read of [host.readFleet, host.readRuns]) expect(read).not.toHaveBeenCalled();
  });
});

describe('deployment jobs in Service Details', () => {
  const running = { id: 'job-1', deploymentId: 'demo', action: 'stop', state: 'running', status: null,
    reason: null, mutated: false, startedAt: '2026-11-19T17:58:00.000Z', endedAt: null };
  const control = (renderer: ReactTestRenderer, name: string) => renderer.root.findByProps({ accessibilityLabel: name });
  beforeEach(() => {
    mockServices(hostA);
    host.readControl.mockResolvedValue({ jobId: running.id });
  });
  it('leads with the active slot issue and opens both issue and repository routes', async () => {
    const repo = 'XelHaku/luma';
    host.readCatalog.mockResolvedValue(catalog([{ ...demo, label: 'luma', repo }]));
    mockServices(inventory({ state: 'complete', groups: [family('orbi-demo', 'matched', 'demo', [
      unit('orbi-demo@1.service', 'service', 'active', 'running'), unit('orbi-demo@1.timer', 'timer', 'active', 'waiting'),
    ])] }));
    const ok = { state: 'available', observedAt: stamp, problems: [] };
    host.readBoard.mockResolvedValue({ ...ok, services: [{ group: 'orbi-demo', deploymentId: 'demo', label: 'luma', repo, state: 'running', setup: 'ok',
      model: { provider: 'openai-codex', model: 'gpt-6.3-astra', thinking: 'high' } }] });
    host.readWork.mockResolvedValue({ ...ok, work: [
      { deploymentId: 'second', slot: 1, read: 'done', issue: { number: 7, title: 'Other repository' } },
      { deploymentId: 'demo', slot: 2, read: 'done', issue: { number: 8, title: 'Inactive slot' } },
      { deploymentId: 'demo', slot: 1, read: 'done', issue: { number: 1058, title: 'Tricorn' } },
    ] });
    host.readOverview.mockResolvedValue({ sections: { needsYou: ok, merged: ok, queued: ok }, repos: [], merged: [],
      needsYou: [1, 2, 3].map(number => ({ number, deploymentId: number === 3 ? 'second' : 'demo', repoLabel: 'luma',
        title: `Blocked ${number}`, reason: { labelRole: 'blocked' }, class: 'needs_you', retryable: true })) });
    host.listSessions.mockResolvedValue({ sessions: [{ agentId: 'existing', title: 'Planning', status: 'idle', updatedAt: stamp }], choices: [] });
    host.readConfig.mockResolvedValue({ keys: { max_concurrency: { value: 1 }, dispatch_label: { value: 'ai-ready' } } });
    const { renderer, press, openScreen } = await render();
    await press('orbi-demo');
    expect(text(renderer)).toContain('luma\nXelHaku/luma\nRunning · #1058 Tricorn\nStop\nSession\nMore\nModel: openai-codex/gpt-6.3-astra · high');
    expect(text(renderer)).not.toMatch(/Repository:|Back to Services|Worker running|Update|Slots: 1|Start|Check health|Send test message|Milestone|Remove deployment|Blocked 3/);
    expect(text(renderer)).toContain('Retry 2\n#1 Blocked 1\n#2 Blocked 2\nSessions\nPlanning');
    expect(control(renderer, 'Stop').props.style({}).backgroundColor).toBe('#abc');
    for (const label of ['Slots (1)', 'Diagnostics']) expect(control(renderer, label).props.accessibilityState.expanded).toBe(false);
    await press('Running · #1058 Tricorn');
    expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: 'demo', issue: '1058' } });
    await press('More');
    expect(text(renderer)).toContain('Issues\nUpdate\nSlots: 1\nMilestone: Unavailable\nCheck health\nSend test message\nRemove deployment');
    await act(async () => renderer.root.findByProps({ accessibilityRole: 'button', accessibilityLabel: 'Issues' }).props.onPress());
    expect(openScreen).toHaveBeenLastCalledWith({ screenId: 'issues', params: { deploymentId: 'demo' } });
    await press('Diagnostics');
    expect(text(renderer)).toContain('Capacity\n1\nDispatch label\nai-ready');
    await press('More');
    await press('Slots: 1');
    expect(control(renderer, 'Decrease slots').props.disabled).toBe(true);
  });
  it('opens recent sessions on this host and shows the rest in All sessions', async () => {
    host.listSessions.mockResolvedValue({ sessions: [1, 2, 3, 4].map(id => ({ agentId: `agent-${id}`, title: `Plan ${id}`, status: 'idle', updatedAt: stamp })), choices: [] });
    const { renderer, press } = await render({ service: 'orbi-demo' });
    expect(host.listSessions).toHaveBeenCalledWith({ deploymentId: 'demo' });
    expect(text(renderer)).toContain('Plan 3');
    expect(text(renderer)).not.toContain('Plan 4');
    const first = renderer.root.find(node => node.props.accessibilityLabel?.startsWith('Plan 1,'));
    await press(first.props.accessibilityLabel);
    expect(openAgent).toHaveBeenCalledWith({ agentId: 'agent-1', serverId: 'host-a' });
    await press('All sessions');
    expect(text(renderer)).toContain('Plan 4');
  });
  it('does not link an issue from another repository or inactive slot, and folds raw problems away', async () => {
    mockServices(inventory({ state: 'complete', groups: [family('orbi-demo', 'matched', 'demo', [
      unit('orbi-demo@1.service', 'service', 'active', 'running'),
    ])] }));
    host.readFleet.mockResolvedValue({ state: 'partial', lastSuccessfulAt: stamp, problems: [{ source: 'systemd', code: 'read_failed' }],
      data: { repo: demo.repo, units: [], status: { slots: [
        { slot: 1, repo: second.repo, held: true, issue: 12 }, { slot: 2, repo: demo.repo, held: true, issue: 13 },
      ] } } });
    const { renderer, press } = await render({ service: 'orbi-demo' });
    expect(renderer.root.findByProps({ testID: 'orbi-service-status' }).props.children).toBe('Running');
    expect(text(renderer)).not.toContain('systemd: read_failed');
    await press('Diagnostics');
    expect(text(renderer)).toContain('systemd: read_failed');
  });
  it.each([['inactive', 'dead', 'Idle · next check in 3 min'], ['failed', 'failed', 'Failed · last run failed 10 min ago']])(
    'uses timer timestamps for a %s worker', async (state, sub, expected) => {
      mockServices(inventory({ state: 'complete', groups: [family('orbi-demo', 'matched', 'demo', [
        unit('orbi-demo@1.service', 'service', state, sub), unit('orbi-demo@1.timer', 'timer', 'active', 'waiting'),
      ])] }));
      host.readFleet.mockResolvedValue({ state: 'available', lastSuccessfulAt: stamp, problems: [], data: { repo: demo.repo, units: [
        { id: 'orbi-demo@1.timer', nextTrigger: 'Thu 2026-11-19 18:03:00 UTC', lastTrigger: 'Thu 2026-11-19 17:50:00 UTC' },
      ] } });
      const { renderer } = await render({ service: 'orbi-demo' });
      expect(renderer.root.findByProps({ testID: 'orbi-service-status' }).props.children).toBe(expected);
      expect(control(renderer, 'Stop').props.disabled).toBe(false);
    });
  it('checks health and sends a test only on demand', async () => {
    const { renderer, press } = await render({ service: 'orbi-demo' });
    expect(host.readControl).not.toHaveBeenCalled();
    host.jobs.mockResolvedValue([{ ...running, action: 'health', state: 'succeeded', health: {
      state: 'attention', doctor: { state: 'failed', failed: ['timer'] }, prerequisites: { failed: ['gh_auth'] },
      host_load: { state: 'ok', load_1m: 3.5, cpus: 24 },
    } }]);
    await press('More'); await press('Check health');
    expect(host.readControl).toHaveBeenCalledWith({ deploymentId: 'demo', action: 'health' });
    expect(text(renderer)).toContain("Needs attention: a worker timer isn't enabled.");
    host.jobs.mockResolvedValue([{ ...running, action: 'notify', state: 'failed', reason: 'exit_1' }]);
    await press('More'); await press('Send test message');
    expect(host.readControl).toHaveBeenCalledWith({ deploymentId: 'demo', action: 'notify' });
    expect(text(renderer)).toContain("Couldn't send (exit_1)");
  });
  it('only offers removal for this screen’s nonempty preview', async () => {
    const preview = { ...running, deploymentId: null, action: 'prune', state: 'succeeded', candidates: [1,2,3].map(i => ({ kind: 'worktree', name: `A/b#${i}` })) };
    host.jobs.mockResolvedValue([preview]);
    const { renderer, press, back } = await render();
    expect(text(renderer)).not.toContain('Remove 3 items');
    await press('Host'); await press('Clean up');
    expect(host.readControl.mock.calls).toEqual([[{ action: 'prune' }]]);
    expect(text(renderer)).toContain('A/b#3');
    await press('Remove 3 items');
    expect(host.readControl).toHaveBeenLastCalledWith({ action: 'prune', previewId: 'job-1' });
    await press('orbi-demo'); await back();
    expect(text(renderer)).not.toContain('Remove 3 items');
    host.readControl.mockResolvedValue({ jobId: 'job-2' });
    host.jobs.mockResolvedValue([{ ...preview, id: 'job-2', candidates: [] }]);
    await press('Host'); await press('Clean up');
    expect(text(renderer)).toContain('Nothing to clean up');
    expect(text(renderer)).not.toContain('Remove');
  });
  it('selects host models and open milestones, then re-reads effective settings', async () => {
    const keys = { pi_provider: { value: 'openai-codex' }, pi_model: { value: 'gpt-6.3-astra' }, active_milestone: { value: null } };
    host.readConfig.mockResolvedValue({ keys });
    host.candidates.mockResolvedValue({ models: [{ key: 'a'.repeat(16), provider: 'zai', model: 'glm-5', count: 1 }] });
    host.milestones.mockResolvedValue(['v1.0', 'v1.1']);
    const { renderer, press } = await render();
    await press('orbi-demo');
    await press('Model: openai-codex/gpt-6.3-astra');
    await press('Allow a paid (metered) model');
    host.jobs.mockResolvedValue([{ ...running, action: 'model', model: 'zai/glm-5', status: 'applied', state: 'succeeded', endedAt: stamp }]);
    const changed = { ...keys, pi_provider: { value: 'zai' }, pi_model: { value: 'glm-5' } };
    host.readConfig.mockResolvedValue({ keys: changed });
    await press('zai/glm-5');
    expect(host.readControl).toHaveBeenCalledWith({ deploymentId: 'demo', action: 'model', modelKey: 'a'.repeat(16), allowMetered: true });
    expect(text(renderer)).toContain('Model: zai/glm-5');
    await press('More'); await press('Milestone: None');
    expect(host.milestones).toHaveBeenCalledWith({ deploymentId: 'demo' });
    host.jobs.mockResolvedValue([{ ...running, id: 'job-2', action: 'milestone', title: 'v1.1', status: 'applied', state: 'succeeded', endedAt: stamp }]);
    host.readConfig.mockResolvedValue({ keys: { ...changed, active_milestone: { value: 'v1.1' } } });
    await press('v1.1');
    expect(host.readControl).toHaveBeenCalledWith({ deploymentId: 'demo', action: 'milestone', title: 'v1.1' });
    await press('More');
    expect(text(renderer)).toContain('Milestone: v1.1');
  });
  it('disables Update all in the Host sheet while a job is running', async () => {
    host.jobs.mockResolvedValue([{ ...running, deploymentId: null, action: 'update_all' }]);
    const { renderer, press } = await render();
    await press('Host');
    expect(control(renderer, 'Update all').props.disabled).toBe(true);
    expect(host.readControl).not.toHaveBeenCalled();
  });
  it('confirms Update all and shows each partial result', async () => {
    const { renderer, press } = await render();
    await press('Host'); await press('Update all');
    expect(text(renderer)).toContain("Waits up to 50 minutes for running work to finish, then updates each deployment's engine and starts it again.");
    expect(host.readControl).not.toHaveBeenCalled();
    host.jobs.mockResolvedValue([{ ...running, deploymentId: null, action: 'update_all', state: 'failed', endedAt: stamp, reason: 'incomplete',
      deployments: [{ repo: 'Example/project', status: 'updated', oldVersion: '1', newVersion: '2' },
        { repo: 'Example/other', status: 'failed', error: 'pin_mismatch' }] }]);
    await press('Confirm update all');
    expect(host.readControl).toHaveBeenCalledWith({ action: 'update_all' });
    expect(text(renderer)).toContain("Some deployments didn't update");
    expect(text(renderer)).toContain('Example/project · Updated · 1 → 2');
    expect(text(renderer)).toContain("Example/other · Couldn't update (pin_mismatch)");
  });
  it('requires the repository name before removing and returns to Services', async () => {
    const { renderer, press, openScreen } = await render();
    await press('orbi-demo');
    await press('More'); await press('Remove deployment');
    const type = (name: string) => act(async () => control(renderer, 'Type project to confirm').props.onChangeText(name));
    await type('wrong');
    expect(control(renderer, 'Remove').props.disabled).toBe(true);
    await type('project');
    expect(control(renderer, 'Remove').props.disabled).toBe(false);
    host.jobs.mockResolvedValue([{ ...running, action: 'remove', state: 'succeeded', endedAt: stamp }]);
    mockServices(inventory({ state: 'complete', groups: [] }));
    await press('Remove');
    expect(host.readControl).toHaveBeenCalledWith({ deploymentId: 'demo', action: 'remove' });
    expect(openScreen).toHaveBeenCalledWith({ screenId: 'services', params: { removed: running.id } });
    expect(text(renderer)).toContain('Removed. The archive can restore it.');
    expect(text(renderer)).toContain('No Orbi units found.');
  });
  it('confirms Stop, disables actions while running and polls to a real result', async () => {
    const { renderer, press } = await render();
    await press('orbi-demo');
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Start' })).toHaveLength(0);
    await press('Stop');
    expect(text(renderer)).toContain('Stop finishes or stops running work, then disables the timers.');
    expect(host.readControl).not.toHaveBeenCalled();
    host.jobs.mockResolvedValue([running]);
    await press('Confirm stop');
    expect(host.readControl).toHaveBeenCalledWith({ deploymentId: 'demo', action: 'stop' });
    expect(text(renderer)).toContain('Stopping… 2 min');
    expect(control(renderer, 'Stop').props.disabled).toBe(true);
    expect(control(renderer, 'More').props.disabled).toBe(true);
    host.jobs.mockResolvedValue([{ ...running, state: 'succeeded', status: 'stopped', endedAt: stamp }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); await settle();
    expect(host.jobs).toHaveBeenCalledWith({ deploymentId: 'demo' });
    expect(text(renderer)).toContain('Stopped');
    expect(control(renderer, 'More').props.disabled).toBe(false);
    expect(host.readInventory).toHaveBeenCalledTimes(2);
  });
  it('keeps polling a running job when the inventory read fails but the host is online', async () => {
    host.jobs.mockResolvedValue([running]);
    const { renderer, press, client } = await render();
    await press('orbi-demo');
    host.readInventory.mockRejectedValue(new Error('failed'));
    await act(async () => { await client.invalidateQueries({ queryKey: ['paseo-orbi', 'host-a', 'host', 'services.inventory'] }); });
    await settle();
    expect(text(renderer)).toContain('Last seen');
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Stop' })).toHaveLength(0);
    host.jobs.mockResolvedValue([{ ...running, state: 'succeeded', status: 'stopped', endedAt: stamp }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); await settle();
    expect(text(renderer)).toContain('Stopped');
  });
  it('does not attribute the current capacity to a historical slots receipt', async () => {
    host.jobs.mockResolvedValue([{ ...running, action: 'slots', state: 'succeeded', status: 'applied', endedAt: stamp }]);
    const { renderer, press } = await render();
    await press('orbi-demo');
    expect(text(renderer)).toContain('Slots updated');
    expect(text(renderer)).not.toContain('Slots set to 2');
  });
  it('offers only Stop for a running worker without a timer', async () => {
    mockServices(inventory({ state: 'complete', groups: [family('orbi-demo', 'matched', 'demo', [unit('orbi-demo@1.service', 'service', 'active', 'running')])] }));
    const { renderer, press } = await render();
    await press('orbi-demo');
    expect(control(renderer, 'Stop').props.disabled).toBe(false);
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Start' })).toHaveLength(0);
  });
  it('starts a stopped deployment and disables Start while the job runs', async () => {
    mockServices(inventory({ state: 'complete', groups: [family('orbi-demo', 'matched', 'demo', [unit('orbi-demo@1.service', 'service', 'inactive', 'dead')])] }));
    const { renderer, press } = await render({ service: 'orbi-demo' });
    expect(text(renderer)).toContain('Stopped');
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Stop' })).toHaveLength(0);
    host.jobs.mockResolvedValue([{ ...running, action: 'start' }]);
    expect(control(renderer, 'Start').props.style({}).backgroundColor).toBe('#abc');
    await press('Start');
    expect(host.readControl).toHaveBeenCalledTimes(1);
    expect(host.readControl).toHaveBeenCalledWith({ deploymentId: 'demo', action: 'start' });
    expect(control(renderer, 'Start').props.disabled).toBe(true);
    expect(text(renderer)).toContain('Starting… 2 min');
  });
  it('confirms update, cancels and applies a stepped capacity only after confirmation', async () => {
    const { renderer, press } = await render();
    await press('orbi-demo');
    await press('More'); await press('Update');
    expect(text(renderer)).toContain('Update stops workers, updates the engine and starts again.');
    await press('Cancel');
    await press('More'); await press('Slots: 2'); await press('Decrease slots');
    expect(control(renderer, 'Decrease slots').props.disabled).toBe(true);
    await press('Increase slots'); await press('Increase slots');
    expect(host.readControl).not.toHaveBeenCalled();
    host.jobs.mockResolvedValue([{ ...running, action: 'slots', state: 'succeeded', status: 'applied', endedAt: stamp }]);
    await press('Apply');
    expect(host.readControl).toHaveBeenCalledWith({ deploymentId: 'demo', action: 'slots', slots: 3 });
    expect(text(renderer)).toContain('Slots set to 3');
  });
  it('disables the controls without Kit and names the selected host', async () => {
    host.hosts[0].label = 'BlueBlack';
    host.readCatalog.mockResolvedValue(catalog([{ ...demo, helperInstalled: false }]));
    const { renderer, press } = await render();
    await press('orbi-demo');
    expect(text(renderer)).toContain("Kit's Orbi helper isn't installed on BlueBlack.");
    await press('More');
    for (const label of ['Stop', 'Update', 'Slots: 2', 'Remove deployment']) expect(control(renderer, label).props.disabled).toBe(true);
  });
  it('drops confirmations and hides actions on stale evidence', async () => {
    const { renderer, press, switchTo } = await render();
    await press('orbi-demo'); await press('Stop');
    host.hosts[0].status = 'offline'; await switchTo('host-a', 'services', { service: 'orbi-demo' });
    expect(text(renderer)).toContain(`Last seen ${localStamp}. Current activity unknown.`);
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Stop' })).toHaveLength(0);
    host.hosts[0].status = 'online'; await switchTo('host-a', 'services', { service: 'orbi-demo' });
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Confirm stop' })).toHaveLength(0);
    expect(host.readControl).not.toHaveBeenCalled();
  });
});
const fiveSlots = (change?: 'idle' | 'failed') => family('orbi', 'unmatched', null,
  [1, 2, 3, 4, 5].flatMap(slot => {
    const idle = change === 'idle' && slot === 5;
    const failed = change === 'failed' && slot === 3;
    return [
      unit(`orbi@${slot}.service`, 'service', failed ? 'failed' : idle ? 'inactive' : 'active', failed ? 'failed' : idle ? 'dead' : 'running'),
      unit(`orbi@${slot}.timer`, 'timer', 'active', 'waiting'),
    ];
  }));

describe('health before slot details', () => {
  it('summarizes five slots and discloses instances separately from templates', async () => {
    const group = fiveSlots();
    group.units.push(unit('orbi@.service', 'service', null, null));
    mockServices(inventory({ state: 'complete', groups: [group] }));
    const { renderer, press } = await render();
    await press('orbi');
    expect(renderer.root.findByProps({ testID: 'orbi-service-status' }).props.children).toBe('5 workers running · 5 timers active');
    expect(text(renderer)).not.toMatch(/Slot \d/);
    await press('Slots (5)');
    expect(text(renderer).match(/Slot \d · Worker running · Timer waiting/g)).toHaveLength(5);
    await press('Diagnostics');
    expect(text(renderer)).toContain('Diagnostics');
    expect(text(renderer)).not.toContain('Raw unit data follows');
    const units = renderer.root.findByProps({ testID: 'orbi-service-units' });
    expect(units.findAllByProps({ selectable: true })).toHaveLength(11);
    expect(text(renderer)).toMatch(/Slot 1\norbi@1.service:.*\norbi@1.timer:.*\nSlot 2\n/);
    expect(text(renderer)).toContain('Templates\norbi@.service');
  });
  it('does not flag an idle worker with a waiting timer', async () => {
    mockServices(inventory({ state: 'complete', groups: [fiveSlots('idle')] }));
    const { renderer, press } = await render();
    await press('orbi');
    expect(renderer.root.findByProps({ testID: 'orbi-service-status' }).props.children).toBe('4 workers running · 1 idle');
    expect(text(renderer)).not.toContain('Slot 5');
  });
  it('names the failed worker before disclosure', async () => {
    mockServices(inventory({ state: 'complete', groups: [fiveSlots('failed')] }));
    const { renderer, press } = await render();
    await press('orbi');
    expect(text(renderer)).toMatch(/4 workers running · 5 timers active\nSlot 3 · Worker failed\n/);
  });
  it('distinguishes installed templates from observed workers', async () => {
    mockServices(inventory({ state: 'complete', groups: [family('orbi', 'unmatched', null, [
      unit('orbi@.service', 'service', null, null), unit('orbi@.timer', 'timer', null, null),
    ])] }));
    const { renderer, press } = await render();
    await press('orbi');
    expect(renderer.root.findByProps({ testID: 'orbi-service-status' }).props.children).toBe('Stopped');
    expect(text(renderer)).not.toMatch(/Slots \(\d+\)/);
  });
});

it('shows host GitHub budgets, warning only below 10%, and refreshes account with services', async () => {
  host.hosts[0].label = 'BlueBlack';
  mockServices(hostA);
  const resetAt = new Date(1766140920000).toISOString();
  host.readAccount.mockResolvedValueOnce({ state: 'connected', login: 'octo', observedAt: stamp,
    rest: { remaining: 4812, limit: 5000, resetAt }, graphql: { remaining: 0, limit: 5000, resetAt } })
    .mockResolvedValueOnce({ state: 'logged_out', observedAt: stamp })
    .mockResolvedValueOnce({ state: 'unavailable', reason: 'not_installed', observedAt: stamp });
  const { renderer, press } = await render();
  expect(text(renderer)).toContain('GitHub: octo');
  expect(text(renderer)).toContain('REST 4,812 of 5,000');
  const time = new Date(resetAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  const warnings = renderer.root.findAllByType('Text' as any).filter(node => node.props.style?.color === '#ff0').map(node => node.children.join(''));
  expect(warnings).toContain(`GraphQL 0 of 5,000, resets ${time}`);
  expect(text(renderer)).not.toContain('REST 4,812 of 5,000, resets');
  await press('Refresh');
  expect(host.readAccount).toHaveBeenLastCalledWith({ manualRefresh: true });
  expect(text(renderer)).toContain("GitHub isn't connected on BlueBlack. Run gh auth login on that computer.");
  await press('Refresh');
  expect(text(renderer)).toContain("GitHub CLI (gh) isn't installed on BlueBlack.");
});

it('refreshes GitHub independently when inventory is off and treats exactly 10% as healthy', async () => {
  const rest = { remaining: 499, limit: 5000, resetAt: stamp };
  host.readAccount.mockResolvedValueOnce({ state: 'connected', login: 'octo', observedAt: stamp,
    rest, graphql: { ...rest, remaining: 500 } }).mockResolvedValueOnce({ state: 'logged_out', observedAt: stamp });
  const { renderer, press } = await render();
  expect(text(renderer)).toContain('REST 499 of 5,000, resets');
  expect(text(renderer)).not.toContain('GraphQL 500 of 5,000, resets');
  await press('Refresh');
  expect(host.readAccount).toHaveBeenLastCalledWith({ manualRefresh: true });
  expect(text(renderer)).toContain("GitHub isn't connected on Host A.");
  expect(host.readInventory).not.toHaveBeenCalled();
});

it('keeps the shared refresh busy until the initial GitHub read finishes and polls at cache expiry', async () => {
  mockServices(hostA);
  let finish!: (value: unknown) => void;
  host.readAccount.mockClear().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ state: 'unavailable', reason: 'not_installed', observedAt: new Date(Date.parse(stamp) + 10000).toISOString() })
    .mockResolvedValueOnce({ state: 'logged_out', observedAt: new Date(Date.parse(stamp) + 10000).toISOString() });
  const { renderer, press } = await render();
  expect(renderer.root.findByProps({ accessibilityLabel: 'Refresh' }).props.disabled).toBe(true);
  await act(async () => finish({ state: 'logged_out', observedAt: new Date(Date.parse(stamp) - 50000).toISOString() }));
  await settle();
  expect(text(renderer)).toContain("GitHub isn't connected");
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  await settle();
  expect(host.readAccount).toHaveBeenNthCalledWith(2, {});
  expect(text(renderer)).toContain("GitHub CLI (gh) isn't installed");
  await press('Refresh');
  expect(host.readAccount).toHaveBeenNthCalledWith(3, { manualRefresh: true });
});

it('does not count missing configuration, masked or not-found families as needing attention', async () => {
  const groups = ['casino', 'masked', 'missing'].map((id, i) => ({
    ...family(`orbi-${id}`, 'unmatched', null, [unit(`orbi-${id}@1.timer`, 'timer', 'failed', 'failed', ['loaded', 'masked', 'not-found'][i])]),
    notSetUp: id === 'casino',
  }));
  mockServices(inventory({ state: 'complete', groups }));
  const { renderer } = await render();
  expect(rowPage(renderer, 'orbi-casino')).toContain('Not set up');
  expect(text(renderer)).not.toMatch(/need attention|need you/);
});

it('creates from Services with host defaults, explains conflicts and opens only the linked result', async () => {
  const modelKey = 'a'.repeat(16);
  host.candidates.mockResolvedValue({ models: [{ key: modelKey, provider: 'p', model: 'm', count: 2 }], repositories: [
    { nameWithOwner: 'Example/project', deployed: true }, { nameWithOwner: 'Acme/newapp', deployed: false },
  ] });
  mockServices(hostA);
  host.readControl.mockResolvedValueOnce({ refused: 'checkout_conflict' }).mockResolvedValueOnce({ jobId: 'job-2' });
  const { press, renderer, openScreen, switchTo } = await render();
  await press('Host'); await press('New deployment');
  expect(openScreen).toHaveBeenCalledWith({ screenId: 'services', params: { create: 'true' } });
  expect(renderer.root.findByProps({ accessibilityLabel: 'Example/project · Already deployed' }).props.disabled).toBe(true);
  expect(text(renderer)).toContain('p/m · used by 2');
  await press('Acme/newapp');
  await press('Create');
  expect(host.readControl).toHaveBeenCalledWith({ action: 'create', repo: 'Acme/newapp', modelKey, slots: 1, allowMetered: false });
  expect(text(renderer)).toContain("A different repository already uses /…/newapp's folder name.");
  await press('Increase slots');
  await press('Allow a paid (metered) model');
  host.jobs.mockResolvedValue([{ id: 'job-2', action: 'create', phase: 'clone', state: 'running' }]);
  await press('Create');
  expect(host.readControl).toHaveBeenLastCalledWith({ action: 'create', repo: 'Acme/newapp', modelKey, slots: 2, allowMetered: true });
  expect(text(renderer)).toContain('Cloning…');
  host.jobs.mockResolvedValue([{ id: 'job-2', action: 'create', state: 'succeeded', status: 'started' }]);
  host.readCatalog.mockResolvedValue(catalog([demo, { ...second, repo: 'Acme/newapp', label: 'newapp' }]));
  mockServices(inventory({ state: 'complete', groups: [family('orbi-second', 'matched', 'second', [])] }));
  // Paseo can retain the creation route underneath the newly pushed details.
  openScreen.mockImplementation(() => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(5100); }); await settle(); await settle();
  await switchTo('host-a', 'services', { create: 'true' });
  expect(openScreen).toHaveBeenCalledTimes(2);
  expect(openScreen).toHaveBeenLastCalledWith({ screenId: 'services', params: { service: 'orbi-second' } });
  await switchTo('host-a', 'services', openScreen.mock.lastCall![0].params);
  expect(text(renderer)).toContain('newapp\nAcme/newapp');
  await press('More');
  expect(text(renderer)).toContain('Issues\nUpdate');
});

it('offers creation with the empty discovery notice and explains the missing provider prerequisite', async () => {
  host.readCatalog.mockResolvedValue({ state: 'unconfigured', entries: [], problems: [] });
  host.candidates.mockResolvedValue({ models: [], repositories: [] });
  const { press, renderer, openScreen } = await render();
  await press('Host'); await press('New deployment');
  expect(openScreen).toHaveBeenCalledWith({ screenId: 'services', params: { create: 'true' } });
  expect(text(renderer)).toContain('Configure a Pi provider and model on an existing Orbi deployment first.');
  expect(renderer.root.findByProps({ accessibilityLabel: 'Create' }).props.disabled).toBe(true);
});

it('routes a family by label and supports direct service links', async () => {
  mockServices(inventory({ state: 'complete', groups: [family('luma', 'unmatched', null, [])] }));
  const { press, openScreen } = await render();
  await press('luma');
  expect(openScreen).toHaveBeenCalledWith({ screenId: 'services', params: { service: 'luma' } });
  const { renderer } = await render({ service: 'luma' });
  expect(renderer.root.findByProps({ testID: 'orbi-service-details-heading' }).props.children).toBe('luma');
  expect(text(renderer)).not.toContain('Back to Services');
});

it('filters 14 available repositories behind one Issues chip', async () => {
  const labels = ['arenaton', 'fractal-forge', 'research-forge', ...Array.from({ length: 11 }, (_, i) => `project-${i}`)];
  host.readCatalog.mockResolvedValue(catalog(labels.map(label => ({ ...demo, label, id: label, repo: `Example/${label}` }))));
  const { renderer, press, openScreen } = await render({}, 'issues');
  expect(text(renderer)).toContain('arenaton ▾');
  expect(text(renderer)).not.toContain('fractal-forge');
  await press('Select arenaton');
  const rows = () => renderer.root.findByType('FlatList' as any).findAllByProps({ accessibilityRole: 'button' });
  expect(rows()).toHaveLength(14);
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Search' }).props.onChangeText('forge'));
  expect(rows().map(row => row.props.accessibilityLabel)).toEqual(['fractal-forge, Example/fractal-forge', 'research-forge, Example/research-forge']);
  await press('research-forge, Example/research-forge');
  expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: 'research-forge' } });
  expect(renderer.root.findAllByType('Modal' as any)).toHaveLength(0);
});
