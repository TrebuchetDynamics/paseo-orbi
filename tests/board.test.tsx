import './helpers/host';
import { host } from './helpers/host';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { Shell } from '../client/shell';
import type { DeploymentCatalog } from '../shared/common';
import { Overview } from '../shared/overview';
import { ActionButton } from '../client/action-button';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const stamp = '2026-11-19T18:00:00.000Z';
const repo = 'Example/project';
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
});
const demo: DeploymentCatalog['entries'][number] = { id: 'demo', label: 'Demo', repo, adapter: 'orbi-0.7.41-release', status: 'available', problems: [], capacity: 2, helperInstalled: true };
const props = (id = 'host-a'): PluginScreenProps => ({
  theme: { colors: { surface0: '#111', surface1: '#222', surface2: '#2a2a2a', border: '#555', foreground: '#eee', foregroundMuted: '#aaa', accent: '#abc', accentForeground: '#000', statusSuccess: '#0f0', statusWarning: '#ff0', statusDanger: '#f00' } },
  host: { id, label: host.hosts.find(item => item.serverId === id)?.label ?? 'Host A' },
  layout: { compact: true, platform: 'ios' }, params: {},
} as PluginScreenProps);
const settle = async () => { for (let n = 0; n < 3; n++) await act(async () => { await vi.advanceTimersByTimeAsync(2); }); };
async function render(params: PluginScreenProps['params'] = {}, route = 'fleet') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cleanups.push(() => client.clear());
  const openScreen = vi.fn();
  const tree = (id = 'host-a', nextRoute = route, next = params) => <QueryClientProvider client={client}><Shell {...props(id)} params={next} route={nextRoute} openScreen={openScreen} /></QueryClientProvider>;
  let renderer!: ReactTestRenderer;
  vi.useFakeTimers(); vi.setSystemTime(new Date(stamp));
  await act(async () => { renderer = create(tree()); });
  cleanups.push(async () => { await act(async () => renderer.unmount()); });
  await settle();
  const press = async (label: string) => { await act(async () => renderer.root.find(node => node.props.accessibilityLabel === label && !!node.props.onPress).props.onPress()); await settle(); };
  const switchTo = async (id: string, nextRoute = route, next = params) => { await act(async () => renderer.update(tree(id, nextRoute, next))); await settle(); };
  return { renderer, press, switchTo, openScreen };
}
const text = (renderer: ReactTestRenderer) => renderer.root.findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
const ok = { state: 'available', observedAt: stamp, problems: [] };
const origin = { deploymentId: 'generator-tridi-1', repoLabel: 'generator-tridi' };
const other = { deploymentId: 'arenaton-2', repoLabel: 'arenaton' };
const question = { id: 'align', decision_class: 'authority', question: 'Which?', summary: 'Pick an aligner', kind: 'choice', options: [
  { label: 'Use WhisperX', recommended: true, action: 'amend_requeue', description: 'Whisper', consequence: 'Requires GPU' },
  { label: 'Use MFA', recommended: false, action: 'amend_requeue', description: 'CPU only' },
] };
const issue = { ...origin, class: 'needs_you', updatedAt: stamp, url: '', number: 255, title: 'Measure mark timing', answered: false, retryable: false, reason: { question, labelRole: 'blocked', failure: { reason_code: 'provider_balance', action_code: 'top_up_balance', retry_safe: false } } };
const overview = Overview.parse({
  sections: { needsYou: ok, merged: ok, queued: ok, running: ok },
  needsYou: [issue, { ...issue, ...other, reason: { labelRole: 'needs_detail' } },
    { ...issue, number: 256, reason: { labelRole: 'needs_detail', question: { ...question, kind: 'text', options: [] } } }],
  running: [{ ...other, slot: 1, issue: { number: 599, title: 'Landing hero' } }, { ...origin, slot: 2 }],
  merged: Array.from({ length: 10 }, (_, i) => ({ ...other, number: i + 1, title: 'Done', closedAt: '2026-11-19T16:00:00Z' })),
  repos: [other, origin, ...Array.from({ length: 12 }, (_, i) => ({ deploymentId: `repo${i}`, repoLabel: `repo${i}` }))]
    .map(({ deploymentId, repoLabel }, i) => ({ deploymentId, label: repoLabel, repo: `Example/${repoLabel}`,
      needsYou: [1, 2][i] ?? 0, running: i < 2 ? 1 : 0, queued: i ? 0 : 2 })),
});
const services = Array.from({ length: 15 }, (_, i) => ({
  group: `orbi-${i}`, label: i ? `repo${i}` : 'fractal-forge', deploymentId: i ? `repo${i}` : other.deploymentId,
  state: i < 3 ? 'running' : i < 9 ? 'idle' : 'stopped', setup: 'ok',
  model: { provider: 'openai', model: 'gpt-6.3-astra', thinking: 'high' },
}));
beforeEach(() => {
  host.readBoard.mockResolvedValue({ ...ok, services });
  host.readWork.mockReset().mockResolvedValue({ ...ok, work: [] });
  vi.clearAllMocks();
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [demo], problems: [] });
  host.readOverview.mockResolvedValue(overview);
});
const headings = (r: ReactTestRenderer) => r.root.findAllByProps({ accessibilityRole: 'header' }).map(node => node.children.join(''));
it('names the empty host without a setup guide or repository reads', async () => {
  host.readBoard.mockResolvedValue({ ...ok, services: [] });
  host.readCatalog.mockResolvedValue({ state: 'unconfigured', entries: [], problems: [] });
  host.readOverview.mockResolvedValue({ ...overview, repos: [], needsYou: [], running: [], merged: [] });
  const { renderer, openScreen } = await render();
  expect(text(renderer)).toContain('No Orbi deployments found on Host A.');
  expect(text(renderer)).not.toContain('Setup guide');
  for (const read of [host.readAttention, host.readIssues, host.readFleet, host.readRuns, host.readConfig, openScreen]) expect(read).not.toHaveBeenCalled();
});
it.each(['blockers', 'runs'])('renders bare or malformed %s links as the board in place', async route => {
  for (const issue of [undefined, '', '0', 'not-a-number']) {
    const { renderer, openScreen } = await render(issue === undefined ? {} : { issue }, route);
    expect(renderer.root.findByProps({ testID: 'orbi-board' })).toBeDefined(); expect(openScreen).not.toHaveBeenCalled();
  }
});

it('shows all states and models before work and overview, then links the enriched service', async () => {
  let finishWork!: (work: unknown) => void;
  host.readWork.mockReturnValueOnce(new Promise(resolve => { finishWork = resolve; }));
  host.readOverview.mockReturnValueOnce(new Promise(() => {}));
  const { renderer, press, openScreen } = await render();
  const page = text(renderer);
  expect(page).toContain('3 running · 6 idle · 6 stopped');
  for (const { label, state } of services) expect(page).toContain(`${label} · ${state[0].toUpperCase()}${state.slice(1)}`);
  expect(page.match(/gpt-6.3-astra · high/g)).toHaveLength(15);
  expect(page.match(/Reading issue…/g)).toHaveLength(3);
  finishWork({ ...ok, work: [{ ...other, slot: 1, read: 'done', issue: { number: 1058, title: 'Tricorn⁸ Julia' } }] });
  await settle();
  expect(text(renderer)).toContain('No issue reported yet');
  await press('fractal-forge · Running, #1058 Tricorn⁸ Julia, gpt-6.3-astra · high');
  expect(openScreen).toHaveBeenCalledWith({ screenId: 'services', params: { service: 'orbi-0' } });
});
it('omits partial queue counts without losing other facts', async () => {
  host.readOverview.mockResolvedValue({ ...overview, sections: { ...overview.sections, queued: { ...ok, state: 'partial' } } });
  const { renderer } = await render({}, 'services');
  const page = text(renderer);
  expect(page.match(/ · (Running|Idle|Stopped)/g)).toHaveLength(15);
  expect(page.match(/gpt-6.3-astra · high/g)).toHaveLength(15);
  expect(page).toContain('1 needs you');
  expect(page).not.toMatch(/queued|Activity unknown|Counts incomplete/);
});
it('prioritizes stopped services needing help and confirms host updates', async () => {
  host.readBoard.mockResolvedValue({ ...ok, services: [services[3], { ...services[0], label: 'zed', state: 'stopped' }] });
  host.readOverview.mockResolvedValue({ ...overview, repos: [{ ...overview.repos[0], needsYou: 7 }, ...overview.repos.slice(1)] });
  const { renderer, press } = await render();
  expect(text(renderer)).toMatch(/zed · Stopped.*2 queued.*7 need you.*repo3 · Idle/s);
  await press('Host');
  expect(text(renderer)).toMatch(/New deployment.*Update all.*Clean up/s);
  await press('Update all');
  expect(text(renderer)).toContain('Confirm update all');
  expect(host.readControl).not.toHaveBeenCalled();
});
it('moves decisions off the board and discloses recent merges', async () => {
  const { renderer, press, openScreen, switchTo } = await render();
  expect(text(renderer)).not.toContain('generator-tridi · Pick an aligner');
  expect(text(renderer)).not.toContain('Done');
  await press('Show Recently merged');
  expect(text(renderer).match(/arenaton · merged 2 hr ago/g)).toHaveLength(5);
  await press('Show more'); expect(text(renderer).match(/Done/g)).toHaveLength(10);
  await switchTo('host-a', 'needs');
  expect(headings(renderer)[0]).toBe('Needs you');
  expect(text(renderer)).toContain('generator-tridi · Pick an aligner');
  await press('Answer…');
  expect(openScreen).toHaveBeenLastCalledWith({ screenId: 'issues', params: { deploymentId: origin.deploymentId, issue: '256' } });
  for (const read of [host.readFleet, host.readConfig, host.readAttention, host.readIssues, host.readRuns]) expect(read).not.toHaveBeenCalled();
});
it('confirms a short choice before submitting to the originating deployment', async () => {
  host.answer.mockResolvedValue({ ok: true });
  const { renderer, press } = await render({}, 'needs');
  expect(renderer.root.findAllByType(ActionButton).filter(b => b.props.label.startsWith('Use ')).map(b => b.props.variant)).toEqual(['primary', 'secondary']);
  await press('Use MFA'); expect(text(renderer)).toContain('CPU only'); await press('Back');
  await press('Use WhisperX'); expect(text(renderer)).toContain('Requires GPU'); expect(host.answer).not.toHaveBeenCalled();
  await press('Confirm answer');
  expect(host.answer).toHaveBeenCalledWith({ deploymentId: origin.deploymentId, issue: 255, questionId: 'align', action: 'accept', value: 'Use WhisperX' });
  expect(text(renderer)).toContain('Answered — Orbi acts at its next check');
  expect(text(renderer)).not.toContain('Use WhisperX');
});
it('reports each running service independently on a partial read', async () => {
  host.readWork.mockResolvedValue({ ...ok, state: 'partial', work: [
    { ...other, slot: 1, issue: null, read: 'failed' },
    { deploymentId: 'repo1', slot: 1, issue: null, read: 'reading' },
    { deploymentId: 'repo2', slot: 1, issue: null, read: 'done' },
  ] });
  const { renderer } = await render();
  expect(text(renderer)).toContain('fractal-forge · Running\nIssue unavailable');
  expect(text(renderer)).toContain('repo1 · Running\nReading issue…');
  expect(text(renderer)).toContain('repo2 · Running\nNo issue reported yet');
});

it('prefers issues over reading over failed and retains an issue across same-host failures', async () => {
  host.readWork.mockResolvedValueOnce({ ...ok, state: 'partial', work: [
    { ...other, slot: 1, issue: null, read: 'reading' },
    { ...other, slot: 2, issue: { number: 1058, title: 'Tricorn' }, read: 'done' },
    { deploymentId: 'repo1', slot: 1, issue: null, read: 'failed' },
    { deploymentId: 'repo1', slot: 2, issue: null, read: 'reading' },
  ] }).mockRejectedValueOnce(new Error('status failed'))
    .mockResolvedValueOnce({ ...ok, state: 'unavailable', problems: [{ source: 'config', code: 'deadline' }], work: [] });
  const { renderer, press, switchTo } = await render();
  expect(text(renderer)).toContain('repo1 · Running\nReading issue…');
  expect(text(renderer)).toContain('#1058 Tricorn');
  await press('Refresh');
  expect(text(renderer)).toContain('#1058 Tricorn');
  await press('Refresh');
  expect(text(renderer)).toContain('#1058 Tricorn');
  await switchTo('host-b');
  expect(text(renderer)).not.toContain('#1058 Tricorn');
});

it('distinguishes failed work from an empty read and retries independently', async () => {
  host.readWork.mockRejectedValueOnce(new Error('status failed'));
  const { renderer, press } = await render();
  expect(text(renderer)).toContain('Issue unavailable');
  await press('Refresh');
  for (const read of [host.readBoard, host.readWork, host.readOverview]) expect(read).toHaveBeenLastCalledWith({ manualRefresh: true });
  expect(text(renderer)).toContain('No issue reported yet');
});
it('opens detail rather than submitting a larger choice and explains a rejected short choice', async () => {
  const options = ['A', 'B', 'C', 'D'].map(label => ({ ...question.options[0], label }));
  host.readOverview.mockResolvedValue({ ...overview, needsYou: [issue, { ...issue, ...other, reason: { question: { ...question, options } } }] });
  host.answer.mockResolvedValue({ ok: false, reason: 'stale' });
  const { renderer, press, openScreen } = await render({}, 'needs');
  await press('Answer…');
  expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: other.deploymentId, issue: '255' } });
  await press('Use MFA'); await press('Confirm answer');
  expect(text(renderer)).toContain('Question changed or already answered. Refresh the issue.');
  expect(text(renderer)).not.toContain('Answered —');
});

it('orders all state groups by priority then label and explains incomplete setup', async () => {
  const row = (label: string, state: string, setup = 'ok') => ({ ...services[0], group: label, label, state, setup, deploymentId: null, model: null });
  host.readBoard.mockResolvedValue({ ...ok, services: [row('z', 'running'), row('a', 'unknown', 'unknown'),
    row('y', 'running'), row('x', 'stopped', 'missing'), row('b', 'failed', 'invalid'), row('c', 'idle')] });
  const { renderer } = await render();
  expect(text(renderer)).toMatch(/b · Failed.*Check orbi.toml.*y · Running.*z · Running.*c · Idle.*x · Stopped.*Not set up.*a · Unknown.*Setup not read yet/s);
});

it('retains stale decisions without carrying their count into the board', async () => {
  host.readBoard.mockResolvedValue({ ...ok, services: [{ ...services[0], state: 'idle' }] });
  const { renderer, press, switchTo } = await render();
  expect(text(renderer)).toContain('1 needs you');
  host.readOverview.mockResolvedValueOnce({ ...overview, needsYou: [], sections: { ...overview.sections,
    needsYou: { ...ok, state: 'unavailable', problems: [{ source: 'github', code: 'auth_denied' }] } } });
  await press('Refresh');
  expect(text(renderer)).toContain('2 queued');
  expect(text(renderer)).not.toContain('1 needs you');
  await switchTo('host-a', 'needs');
  expect(text(renderer)).toMatch(/Needs you.*Stale.*GitHub denied access.*Pick an aligner/s);
  await press('Retry');
  await switchTo('host-a');
  expect(text(renderer)).toContain('1 needs you');
});
