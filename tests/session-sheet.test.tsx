import { host } from './helpers/host';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { Shell } from '../client/shell';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const openAgent = vi.fn();
const deploymentId = 'demo';
const session = { agentId: 'existing', title: 'Investigate', status: 'idle', updatedAt: '2026-12-23T10:00:00Z', issue: null };
const choices = [{ key: 'first', label: 'Model A' }, { key: 'second', label: 'Model B' }];
let renderer: ReactTestRenderer;
let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-23T10:05:00Z'));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ok = { state: 'available', observedAt: session.updatedAt, problems: [] };
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: deploymentId, label: 'Demo', repo: 'Example/demo', status: 'available' }], problems: [] });
  host.readBoard.mockResolvedValue({ ...ok, services: [{ deploymentId, label: 'Demo', group: 'demo', state: 'idle' }, { deploymentId: null, label: 'Other', group: 'other', state: 'idle' }] });
  host.readWork.mockResolvedValue({ ...ok, work: [{ deploymentId, read: 'done', issue: { number: 66 } }] });
  host.readOverview.mockRejectedValue(new Error('unavailable'));
  host.readIssue.mockResolvedValue({ ...ok, data: null });
  host.listSessions.mockResolvedValue({ sessions: [session], choices });
});
afterEach(async () => {
  await act(async () => renderer.unmount()); client.clear(); vi.useRealTimers();
});
const settle = async () => { for (let i = 0; i < 3; i++) await act(async () => { await vi.advanceTimersByTimeAsync(2); }); };
async function render(issue = false, navigable = true) {
  const props = { theme: { colors: {} }, host: { id: 'host-a', label: 'Host A' }, layout: { compact: true },
    params: issue ? { deploymentId, issue: '66' } : {}, navigation: navigable ? { openAgent, openWorkspace: vi.fn() } : undefined } as PluginScreenProps;
  await act(async () => { renderer = create(<QueryClientProvider client={client}><Shell {...props} route={issue ? 'issues' : 'fleet'} openScreen={vi.fn()} /></QueryClientProvider>); });
  await settle();
}
const button = (name: string) => renderer.root.find(node => node.props.accessibilityLabel === name && !!node.props.onPress);
const text = () => renderer.root.findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
async function press(name: string) {
  await act(async () => { button(name).props.onPress(); }); await settle();
}
it('opens an existing session on the selected host from a configured row only', async () => {
  await render();
  expect(host.listSessions).not.toHaveBeenCalled();
  await press('Session');
  expect(host.listSessions).toHaveBeenCalledWith({ deploymentId });
  await press('Investigate, idle · 5 min ago');
  expect(openAgent).toHaveBeenCalledWith({ agentId: 'existing', serverId: 'host-a' });
  expect(host.startSession).not.toHaveBeenCalled();
});
it('prioritizes matching sessions, warns about the worker and starts only once on confirmation', async () => {
  host.listSessions.mockResolvedValue({ sessions: [session, { ...session, agentId: 'match', issue: 66, title: 'Matching' }], choices });
  let finish!: (result: { agentId: string }) => void;
  host.startSession.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await render(true); await press('Session');
  expect(text()).toMatch(/Matching[\s\S]*Investigate/);
  expect(text()).toContain('Orbi is working on this. A session can look and advise, but it does not control the worker.');
  await press('Unblock #66');
  expect(text()).toContain('This starts an agent on Host A and can use your model account.');
  expect(button('Model A').props.accessibilityState.selected).toBe(true);
  expect(host.startSession).not.toHaveBeenCalled();
  const start = button('Start session').props.onPress;
  await act(async () => { start(); start(); });
  expect(button('Start session').props.disabled).toBe(true);
  expect(host.startSession).toHaveBeenCalledExactlyOnceWith({ deploymentId, choiceKey: 'first', purpose: 'unblock', issue: 66 });
  await act(async () => finish({ agentId: 'new' }));
  expect(openAgent).toHaveBeenCalledWith({ agentId: 'new', serverId: 'host-a' });
});
it.each([false, true])('hides controls without navigation (issue: %s)', async issue => {
  await render(issue, false);
  expect(text()).not.toMatch(/^Session$/m);
});
it.each(['transport', 'failed'])('refreshes sessions after %s failure', async failure => {
  if (failure === 'transport') host.startSession.mockRejectedValue(new Error('lost'));
  else host.startSession.mockResolvedValue({ refused: 'failed' });
  await render(); await press('Session'); await press('Plan new issues'); await press('Model B');
  host.listSessions.mockResolvedValue({ sessions: [], choices: [] });
  await press('Start session');
  expect(host.startSession).toHaveBeenCalledWith({ deploymentId, choiceKey: 'second', purpose: 'plan' });
  expect(text()).toContain('The session may not have started. Check the list before trying again.');
  expect(host.listSessions).toHaveBeenCalledTimes(2);
  expect(text()).toContain('No session models found. Start any session in Paseo once, then come back.');
  expect(openAgent).not.toHaveBeenCalled();
});
