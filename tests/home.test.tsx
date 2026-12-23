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
beforeEach(() => {
  vi.clearAllMocks();
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [demo], problems: [] });
  host.readOverview.mockResolvedValue(overview);
});
const headings = (r: ReactTestRenderer) => r.root.findAllByProps({ accessibilityRole: 'header' }).map(node => node.children.join(''));
it('names the empty host without a setup guide or repository reads', async () => {
  host.readCatalog.mockResolvedValue({ state: 'unconfigured', entries: [], problems: [] });
  host.readOverview.mockResolvedValue({ ...overview, repos: [], needsYou: [], running: [], merged: [] });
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

it('shows every repository without a selected deployment and routes by row', async () => {
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [], problems: [] });
  const { renderer, press, openScreen } = await render();
  expect(headings(renderer)).toEqual(['Needs you', 'Running now', 'Recently merged', 'Repositories']);
  const page = text(renderer);
  expect(page).toMatch(/3 need you\s*·\s*2 running\s*·\s*14 repositories/);
  expect(page).toContain('generator-tridi · Pick an aligner');
  expect(page).toContain('arenaton · Needs more detail');
  expect(page).toContain('#599 Landing hero\narenaton · slot 1');
  expect(page).toContain('generator-tridi · slot 2 · working');
  expect(page.match(/arenaton · merged 2 hr ago/g)).toHaveLength(5);
  expect(page.match(/Idle/g)).toHaveLength(12);
  expect(page).not.toMatch(/Current|Open on GitHub|Deployment|Scheduler|▾/);
  await press('Show more'); expect(text(renderer).match(/Done/g)).toHaveLength(10);
  await press('arenaton, 1 needs you · 1 running · 2 queued');
  expect(openScreen).toHaveBeenLastCalledWith({ screenId: 'issues', params: { deploymentId: other.deploymentId } });
  await press('Answer…');
  expect(openScreen).toHaveBeenLastCalledWith({ screenId: 'issues', params: { deploymentId: origin.deploymentId, issue: '256' } });
  for (const read of [host.readFleet, host.readConfig, host.readAttention, host.readIssues, host.readRuns]) expect(read).not.toHaveBeenCalled();
});
it('confirms a short choice before submitting to the originating deployment', async () => {
  host.answer.mockResolvedValue({ ok: true });
  const { renderer, press } = await render();
  expect(renderer.root.findAllByType(ActionButton).filter(b => b.props.label.startsWith('Use ')).map(b => b.props.variant)).toEqual(['primary', 'secondary']);
  await press('Use MFA'); expect(text(renderer)).toContain('CPU only'); await press('Back');
  await press('Use WhisperX'); expect(text(renderer)).toContain('Requires GPU'); expect(host.answer).not.toHaveBeenCalled();
  await press('Confirm answer');
  expect(host.answer).toHaveBeenCalledWith({ deploymentId: origin.deploymentId, issue: 255, questionId: 'align', action: 'accept', value: 'Use WhisperX' });
  expect(text(renderer)).toContain('Answered — Orbi acts at its next check');
  expect(text(renderer)).not.toContain('Use WhisperX');
});
it('retains stale rows independently, retries and refreshes inventory', async () => {
  const { renderer, press } = await render();
  host.readOverview.mockResolvedValueOnce({ ...overview, running: [], sections: { ...overview.sections,
    running: { ...ok, state: 'unavailable', problems: [{ source: 'systemd', code: 'process_limit' }] } } });
  await press('Refresh');
  expect(host.readOverview).toHaveBeenLastCalledWith({ manualRefresh: true });
  expect(host.readInventory).toHaveBeenCalledTimes(2);
  expect(text(renderer)).toContain('The host is busy. Retrying shortly.');
  expect(text(renderer)).toMatch(/Running now.*Stale.*#599/s);
  expect(text(renderer)).not.toMatch(/process_limit|Nothing running/);
  expect(text(renderer)).toContain('Use WhisperX');
  host.readOverview.mockResolvedValueOnce({ ...overview, running: [], needsYou: [{ ...issue, answered: true }] });
  await press('Retry');
  expect(text(renderer)).toContain('Nothing running.');
  expect(text(renderer)).toContain('Answered — Orbi acts at its next check');
  expect(text(renderer)).not.toMatch(/Stale|Retry|Use WhisperX/);
});
it('does not report a failed first read as zero running or an idle repository', async () => {
  host.readOverview.mockResolvedValue({ ...overview, running: [], needsYou: [{ ...issue, reason: { ...issue.reason, question: undefined } }],
    sections: { ...overview.sections, running: { ...ok, state: 'unavailable', problems: [{ source: 'systemd', code: 'process_limit' }] } } });
  const { renderer } = await render();
  expect(text(renderer)).toContain('generator-tridi · The model provider account is out of funds.');
  expect(text(renderer)).toContain('The host is busy. Retrying shortly.');
  expect(text(renderer)).not.toMatch(/0 running|Nothing running|Idle|systemd:|process_limit/);
});
it('opens detail rather than submitting a larger choice and explains a rejected short choice', async () => {
  const options = ['A', 'B', 'C', 'D'].map(label => ({ ...question.options[0], label }));
  host.readOverview.mockResolvedValue({ ...overview, needsYou: [issue, { ...issue, ...other, reason: { question: { ...question, options } } }] });
  host.answer.mockResolvedValue({ ok: false, reason: 'stale' });
  const { renderer, press, openScreen } = await render();
  await press('Answer…');
  expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: other.deploymentId, issue: '255' } });
  await press('Use MFA'); await press('Confirm answer');
  expect(text(renderer)).toContain('Question changed or already answered. Refresh the issue.');
  expect(text(renderer)).not.toContain('Answered —');
});
