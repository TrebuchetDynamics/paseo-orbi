import { host } from './helpers/host';
import { afterEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { Shell } from '../client/shell';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const failure = (number: number, repoLabel = 'shop-app', reason_code = 'github_transient') => ({
  number, repoLabel, deploymentId: `${repoLabel}-1`, title: `Issue ${number}`, class: 'needs_you',
  retryable: number < 12 && reason_code === 'github_transient', reason: { labelRole: 'blocked', failure: { reason_code } },
});
const seven = Array.from({ length: 7 }, (_, i) => failure(i + 6));
const ok = { state: 'available', problems: [], observedAt: new Date().toISOString() };
const overview = { sections: { needsYou: ok, merged: ok }, repos: [], needsYou: seven };
const openScreen = vi.fn();
let tree: ReactTestRenderer;
const client = new QueryClient();
const text = () => tree.root.findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
const settle = async () => act(async () => { await vi.advanceTimersByTimeAsync(10); });
async function press(label: string) {
  await act(async () => tree.root.findAllByProps({ accessibilityLabel: label })[0].props.onPress());
  await settle();
}
async function render(data: object = overview, state = 'idle') {
  vi.useFakeTimers();
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [], problems: [] });
  host.readBoard.mockResolvedValue({ ...ok, services: [{ deploymentId: 'shop-app-1', group: 'orbi-shop', state }] });
  host.readOverview.mockResolvedValue(data);
  const props = { host: { id: 'host-a' }, layout: {}, theme: { colors: {} }, params: {} } as PluginScreenProps;
  await act(async () => { tree = create(<QueryClientProvider client={client}><Shell {...props} route="needs" openScreen={openScreen} /></QueryClientProvider>); });
  await settle();
}
afterEach(async () => {
  await act(async () => tree.unmount()); client.clear(); vi.useRealTimers(); vi.clearAllMocks();
});

it('puts questions before causes, collapses long lists and puts recovery last', async () => {
  await render({ ...overview, needsYou: [{ ...failure(1), class: 'recovering', retryable: false }, ...seven,
    ...Array.from({ length: 5 }, (_, i) => failure(i + 1, 'api', 'base_ci_red')),
    { ...failure(14), reason: { question: { summary: 'Choose a policy', kind: 'text' } } }] });
  expect(text()).toMatch(/Choose a policy.*shop-app · 7 · GitHub was temporarily unavailable\..*api · 5 · The base branch check is failing\. These resume after it is fixed\..*Recovering on their own/s);
  expect(text()).not.toContain('#6 Issue');
  await press('Show issues');
  expect(text()).toContain('#6 Issue');
  await press('Show Recovering on their own');
  expect(text()).toContain('#1 Issue');
});
it('confirms a fixed list and waits for each result, continuing past stale', async () => {
  let finish!: (value: unknown) => void;
  host.relabel.mockImplementation(({ issue }) => issue === 6 ? new Promise(resolve => { finish = resolve; })
    : Promise.resolve(issue === 8 ? { ok: false, reason: 'stale' } : { ok: true }));
  await render(); await press('Retry 6');
  expect(host.relabel).not.toHaveBeenCalled(); expect(text()).toContain('#6, #7, #8, #9, #10, #11');
  host.readOverview.mockResolvedValue({ ...overview, needsYou: [failure(2)] });
  await act(async () => { await vi.advanceTimersByTimeAsync(30100); });
  await press('Confirm retry'); expect(host.relabel).toHaveBeenCalledTimes(1);
  await act(async () => finish({ ok: true })); await settle();
  expect(host.relabel.mock.calls).toEqual(seven.slice(0, 6).map(row => [{ deploymentId: row.deploymentId, issue: row.number, action: 'retry' }]));
  expect(text()).toContain('Retried 5 · 1 changed');
  expect(host.readOverview).toHaveBeenLastCalledWith({ manualRefresh: true });
});
it.each(['partial', 'transport', 'rate_limited', 'forbidden', 'failed'])('stops at %s and retains the result across refresh', async reason => {
  host.relabel.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true });
  if (reason === 'transport') host.relabel.mockRejectedValueOnce(new Error('offline'));
  else host.relabel.mockResolvedValueOnce(reason === 'partial' ? { ok: false, reason: 'failed', partial: 'blocked_removed' } : { ok: false, reason });
  await render(overview, 'stopped'); expect(text()).toContain(' · Stopped');
  await press('Retry 6'); host.readOverview.mockResolvedValue({ ...overview, needsYou: [] }); await press('Confirm retry');
  expect(host.relabel).toHaveBeenCalledTimes(3); expect(text()).toContain('3 not tried');
  expect(text()).toContain('Nothing needs you.');
  if (reason === 'partial' || reason === 'transport') {
    expect(text()).toContain(reason === 'partial' ? '#8 was unblocked but not queued.' : '#8 may have changed. Check it before you retry.');
    await press('Open #8'); expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: 'shop-app-1', issue: '8' } });
  }
  expect(text()).toContain('Orbi is stopped for shop-app. Start it to pick these up.');
  await press('Open service'); expect(openScreen).toHaveBeenCalledWith({ screenId: 'services', params: { service: 'orbi-shop' } });
  expect(host.readControl).not.toHaveBeenCalled();
});
it('forces a fresh overview even when a poll started during the retry', async () => {
  let finishRetry!: (value: unknown) => void, finishPoll!: (value: unknown) => void;
  host.relabel.mockReturnValueOnce(new Promise(resolve => { finishRetry = resolve; }));
  await render({ ...overview, needsYou: [failure(6)] });
  await press('Retry 1'); await press('Confirm retry');
  host.readOverview.mockReturnValueOnce(new Promise(resolve => { finishPoll = resolve; }))
    .mockResolvedValue({ ...overview, needsYou: [] });
  await act(async () => { await vi.advanceTimersByTimeAsync(30100); });
  await act(async () => finishRetry({ ok: true }));
  await act(async () => finishPoll(overview)); await settle();
  expect(host.readOverview).toHaveBeenLastCalledWith({ manualRefresh: true });
  expect(text()).toContain('Nothing needs you.');
});
it('shows the stopped guidance when the board arrives after the retry', async () => {
  let finishBoard!: (value: unknown) => void;
  host.readBoard.mockReturnValueOnce(new Promise(resolve => { finishBoard = resolve; }));
  host.relabel.mockResolvedValueOnce({ ok: true });
  await render({ ...overview, needsYou: [failure(6)] });
  await press('Retry 1');
  host.readOverview.mockResolvedValue({ ...overview, needsYou: [] });
  await press('Confirm retry');
  expect(text()).toContain('Retried 1');
  await act(async () => finishBoard({ ...ok, services: [{ deploymentId: 'shop-app-1', group: 'orbi-shop', state: 'stopped' }] }));
  await settle();
  expect(text()).toContain('Orbi is stopped for shop-app. Start it to pick these up.');
  expect(host.readControl).not.toHaveBeenCalled();
});
