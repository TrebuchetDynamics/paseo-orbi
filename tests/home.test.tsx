import './helpers/host';
import { host } from './helpers/host';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { Shell } from '../client/shell';
import type { DeploymentCatalog } from '../shared/common';
import { statusDocument } from './helpers/status';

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
const blocked = { number: 5, title: 'Deploy', url: `https://github.com/${repo}/issues/5`, label: 'ai-blocked', class: 'needs_you', failure: { reason_code: 'provider_balance' } };
const observed = (data: unknown) => ({ state: 'available', observedAt: stamp, lastSuccessfulAt: stamp, problems: [], data });
const doc = statusDocument(repo, [[162, 'c7aa0bbb'], [7, '12345678']]);
const fleet = observed({ configuredCapacity: 2, status: { ...doc.repositories[0], slots: doc.slots } });
beforeEach(() => {
  vi.clearAllMocks();
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [demo], problems: [] });
  host.readAttention.mockResolvedValue({ complete: true, records: [blocked], problems: [] });
  host.readFleet.mockResolvedValue(fleet);
  host.readConfig.mockResolvedValue({ keys: { dispatch_label: { value: 'ai-ready' }, max_concurrency: { value: 3 } } });
  host.readRuns.mockResolvedValue(observed([{ issue: 7, stage: 'checks', sessions: [], observations: [] },
    { issue: 162, stage: 'review', sessions: [], observations: [{ kind: 'read', at: '2026-11-19T17:58:00Z' }] }]));
  host.readIssues.mockResolvedValue(observed({ records: Array.from({ length: 6 }, (_, i) => ({ number: 90 + i, title: 'Done' })) }));
});
const headings = (r: ReactTestRenderer) => r.root.findAllByProps({ accessibilityRole: 'header' }).map(node => node.children.join(''));
it('prioritizes operator action and occupied slots, then waiting, ready, five merges and deployment', async () => {
  const { renderer, press, openScreen, switchTo } = await render();
  expect(headings(renderer)).toEqual(['Needs you', 'Running now', 'Waiting', 'Next up', 'Recently merged', 'Deployment']);
  const page = text(renderer);
  expect(page).toContain('#5 Deploy\nThe model provider account is out of funds.');
  expect(page).toContain('Slot 1 · #162 Issue 162\nReview · Read 2 min ago');
  expect(page).toContain('1 slot idle');
  expect(page.match(/#162/g)).toHaveLength(1);
  expect(page).toMatch(/Waiting\n#7 Issue 7\n.*checks/i);
  expect(page).toContain('#163 Next');
  expect(page).toContain('#94 Done'); expect(page).not.toContain('#95 Done');
  expect(page).toContain('Capacity: 3'); expect(page).toContain('Dispatch label: ai-ready');
  expect(host.readIssues).toHaveBeenCalledWith({ deploymentId: 'demo', page: 1, state: 'closed', label: 'ai-merged' });
  expect(host.readRuns).toHaveBeenCalledWith({ deploymentId: 'demo' });
  expect(host.explain).not.toHaveBeenCalled();
  await press('Open Example/project issue 5 on GitHub');
  expect(host.openExternalUrl).toHaveBeenCalledWith(blocked.url);
  await press('#5 Deploy, The model provider account is out of funds.');
  expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: 'demo', issue: '5' } });
  const detail = openScreen.mock.lastCall![0];
  await press('View services');
  expect(openScreen).toHaveBeenCalledWith({ screenId: 'services', params: { deploymentId: 'demo' } });
  host.readIssue.mockRejectedValue(new Error('unavailable'));
  host.readIssues.mockResolvedValue(observed({ records: [] }));
  await switchTo('host-a', detail.screenId, detail.params);
  expect(host.readIssue).toHaveBeenCalledWith({ deploymentId: 'demo', issue: 5 });
  expect(text(renderer)).toContain('Issue #5\nUnavailable');
});
it('groups idle slots and uses plain label copy when a report is missing', async () => {
  host.readAttention.mockResolvedValue({ complete: true, records: [{ ...blocked, failure: null, label: 'ai-needs-detail', questionUrl: 'https://example.org' }], problems: [] });
  const idle = statusDocument(repo, []);
  host.readFleet.mockResolvedValue(observed({ status: { ...idle.repositories[0], slots: idle.slots } }));
  const { renderer } = await render();
  expect(text(renderer)).toContain('2 slots idle');
  expect(text(renderer)).toContain('#5 Deploy\nNeeds more detail');
  expect(renderer.root.findByType('ExternalLink' as any).props.href).toBe(blocked.url);
});
it('puts automatic base recovery under Waiting only', async () => {
  host.readAttention.mockResolvedValue({ complete: true, records: [{ ...blocked, number: 6, class: 'recovering', failure: { reason_code: 'base_ci_red' } }], problems: [] });
  const page = text((await render()).renderer);
  expect(page).toContain('Nothing needs you.');
  expect(page).toMatch(/Waiting\n[\s\S]*#6 Deploy\n.*base branch/);
});
it('keeps questions and links on partial reads without claiming absence', async () => {
  const questionUrl = `${blocked.url}#issuecomment-123`;
  host.readAttention.mockResolvedValue({ complete: false, records: [{ ...blocked, failure: null, question: { question: 'Which environment?' }, questionUrl }], problems: [] });
  const { renderer } = await render();
  expect(text(renderer)).toContain('Some issues could not be read');
  expect(text(renderer)).toContain('Which environment?');
  expect(renderer.root.findByType('ExternalLink' as any).props.href).toBe(questionUrl);
  host.readAttention.mockResolvedValue({ complete: false, records: [], problems: [] });
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); }); await settle();
  expect(text(renderer)).not.toContain('Nothing needs you.');
  expect(text(renderer)).toContain('Some issues could not be read');
});
it('explains denied attention reads and retries without guessing why an unheld issue waits', async () => {
  host.readAttention.mockResolvedValueOnce({ complete: false, records: [], problems: [{ source: 'github', code: 'auth_denied' }] });
  host.readRuns.mockResolvedValue(observed([]));
  const { renderer, press } = await render();
  expect(text(renderer)).toContain('GitHub denied access.');
  expect(text(renderer)).toContain('Ask the operator');
  expect(text(renderer)).not.toContain('Nothing needs you.');
  expect(text(renderer)).toContain('#7 Issue 7\nNo worker holds this issue. The reason is unknown.');
  await press('Refresh Needs you');
  expect(text(renderer)).toContain('#5 Deploy');
  expect(text(renderer)).not.toContain("GitHub denied access.");
});
it('keeps attention independent when status is rate limited', async () => {
  host.readFleet.mockResolvedValue({ ...fleet, state: 'stale', lastSuccessfulAt: '2026-11-19T17:58:00Z', problems: [{ source: 'orbi', code: 'rate_limited' }] });
  const { renderer, press } = await render();
  expect(text(renderer)).toContain('Running now\nStale · Updated 2 min ago');
  expect(text(renderer)).toContain('#5 Deploy');
  expect(text(renderer)).toContain("GitHub's limit was reached. Retrying in a minute.");
  host.readFleet.mockResolvedValue(fleet); await press('Refresh Running now');
  expect(text(renderer)).toContain('Running now\nRefresh');
  expect(text(renderer)).not.toMatch(/Running now\n(Current|Stale|Updated)/);
});
it('names the empty host without a setup guide or repository reads', async () => {
  host.readCatalog.mockResolvedValue({ state: 'unconfigured', entries: [], problems: [] });
  const { renderer, openScreen } = await render();
  expect(text(renderer)).toContain('No Orbi deployments found on Host A.');
  expect(text(renderer)).not.toContain('Setup guide');
  for (const read of [host.readAttention, host.readIssues, host.readFleet, host.readRuns, host.readConfig, openScreen]) expect(read).not.toHaveBeenCalled();
});
it.each(['blockers', 'runs'])('renders bare or malformed %s links as Home in place', async route => {
  for (const issue of [undefined, '', '0', 'not-a-number']) {
    const { renderer, openScreen } = await render(issue === undefined ? {} : { issue }, route);
    expect(headings(renderer)[0]).toBe('Needs you'); expect(openScreen).not.toHaveBeenCalled();
  }
});

it('lists the first discovered repository and refreshes discovery when Running now is refreshed', async () => {
  const entry = { ...demo, id: 'paseo-orbi-d83d9f85', label: 'paseo-orbi', repo: 'TrebuchetDynamics/paseo-orbi' };
  host.readCatalog.mockResolvedValueOnce({ state: 'configured', entries: [entry], problems: [] });
  const { renderer, press } = await render();
  expect(renderer.root.findByProps({ accessibilityLabel: 'Select paseo-orbi' })).toBeDefined();
  await press('Refresh Running now');
  expect(host.readCatalog).toHaveBeenLastCalledWith({ manualRefresh: true });
  expect(renderer.root.findByProps({ accessibilityLabel: 'Select Demo' })).toBeDefined();
});

it('keeps a busy fleet code behind diagnostics', async () => {
  host.readFleet.mockResolvedValue({ ...observed(null), state: 'unavailable', problems: [{ source: 'systemd', code: 'process_limit' }] });
  const { renderer, press } = await render();
  expect(text(renderer)).toContain('The host is busy. Retrying shortly.');
  expect(text(renderer)).not.toContain('process_limit');
  await press('Show diagnostics');
  expect(text(renderer)).toContain('systemd: process_limit');
});
