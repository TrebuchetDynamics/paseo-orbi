import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { host } from './helpers/host';
import { Shell } from '../client/shell';
import { selectReports } from '../server/reports';
import { classifyIssue } from '../shared/issues';
import explain from './fixtures/github/explain.json';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const repo = 'Example/project', url = `https://github.com/${repo}/issues/42`, runId = '84360d31';
const now = new Date().toISOString();
const available = (data: unknown) => ({ state: 'available', observedAt: now, lastSuccessfulAt: now, data, problems: [] });
const report = (data: unknown) => ({ status: 'available', attribution: { repo, issue: 42, commentId: 7, updatedAt: now }, data });
const openScreen = vi.fn();
let renderer: ReactTestRenderer;
const client = new QueryClient();
afterEach(async () => { await act(async () => renderer.unmount()); client.clear(); vi.useRealTimers(); vi.clearAllMocks(); });
const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(10); }); };
const text = () => renderer.root.findByProps({ testID: 'orbi-issues' }).findAllByType('Text' as any).map(n => n.children.join('')).join('\n');
async function press(accessibilityLabel: string) {
  await act(async () => renderer.root.findByProps({ accessibilityLabel }).props.onPress()); await settle();
}
async function open(route: string, reports: object = {}, focus?: string, labels = ['ai-blocked'], actions: string[] = [], ticket?: object) {
  vi.useFakeTimers();
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
  host.readIssue.mockResolvedValue(available({ ticket, actions, canCancel: labels.includes('ai-blocked'), issue: { number: 42, title: 'Restore builds', url, labels, ...classifyIssue('open', labels) },
    reports: { ...selectReports(repo, 42, [], [], true), selectedRunId: runId, ...reports }, dependencies: { complete: true, records: [] }, mergeEvidence: 'unknown' }));
  host.readRun.mockImplementation(async ({ runId }) => available({ summary: { runId, observations: [], sessions: [{ sessionId: `session-${runId}`, kind: 'edit', at: now }], problems: [] },
    events: [{ at: now, event: 'run_start', runId, issue: 42 }], pr: { number: 15, checksState: runId === '11111111' ? 'failed' : 'pending', checks: [] } }));
  host.explain.mockResolvedValue(available(explain));
  const props = { route, openScreen, host: { id: 'host-a' }, layout: { compact: true }, theme: { colors: {} }, params: { deploymentId: 'demo', issue: '42', runId: focus } } as unknown as React.ComponentProps<typeof Shell>;
  await act(async () => { renderer = create(<QueryClientProvider client={client}><Shell {...props} /></QueryClientProvider>); });
  await settle(); await settle(); await settle();
}

it('links the decision comment and the blocking issue, keeping attribution under Diagnostics', async () => {
  const questionUrl = `${url}#issuecomment-7`;
  await open('blockers', { questionUrl, question: report({ summary: 'Choose a policy', question: 'Which policy?', decision_class: 'authority', options: [
    { label: 'Strict', description: 'Require approval', consequence: 'Slower rollout', recommended: true },
    { label: 'Relaxed', description: 'Allow exceptions', consequence: 'Less oversight', recommended: false },
  ] }) });
  expect(text()).toMatch(/Issue #42.*Status.*#12.*Needs you.*Needs your decision.*Choose a policy.*Strict.*Recommended.*Require approval.*Slower rollout.*Relaxed.*Allow exceptions.*Less oversight.*Answer on GitHub.*Progress.*Pull request.*Attempts.*Show Run activity/s);
  expect(renderer.root.findAllByProps({ accessibilityLabel: 'Retry' })).toHaveLength(0);
  expect(renderer.root.findByProps({ accessibilityLabel: 'Answer on GitHub' }).props.href).toBe(questionUrl);
  expect(text()).not.toContain('comment 7'); await press('Show Diagnostics'); expect(text()).toContain('comment 7');
  await press('#12'); expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: 'demo', issue: '12' } });
});

it('reads checks and plain resume status only on open and Refresh, retaining attempts on a rate limit', async () => {
  host.explain.mockResolvedValueOnce(available({ ...explain, claim: null, resume: { state: 'waiting', reasons: [{ code: 'checks_pending' }] } }));
  await open('issues', { progress: report({ step: 'review', activity: { kind: 'edit', at: now } }),
    prIdentity: { status: 'available', number: 15, url: explain.attempts[0].pr_url, source: 'scene', runId }, scene: report({ review_round: 3 }) });
  expect(text()).toMatch(/Pull request checks have not finished\..*Reviewing changes.*edit.*Pull request.*3.*Head checks: pending.*Attempts.*22222222.*11111111/s);
  expect(text()).not.toMatch(/checks_pending|session-84360d31/);
  await act(async () => { await vi.advanceTimersByTimeAsync(31000); });
  expect(host.explain).toHaveBeenCalledTimes(1); expect(host.readRun).toHaveBeenCalledTimes(1);
  host.explain.mockResolvedValueOnce({ ...available(null), state: 'unavailable', lastSuccessfulAt: null, problems: [{ source: 'orbi', code: 'rate_limited' }] });
  await press('Refresh selected issue');
  expect(text()).toMatch(/Status.*Stale.*GitHub's limit was reached.*Progress.*Attempts.*11111111/s);
  expect(host.readRun).toHaveBeenCalledTimes(2);
});

it.each(['issues', 'runs'])('opens %s in place with the requested activity and actionable failure', async route => {
  await open(route, { failure: report({ outcome: 'fix_needed', reason_code: 'tests_failed', action_code: 'fix_ticket', retry_safe: false }) }, runId);
  expect(text()).toMatch(/Issue #42.*Needs you.*Tests failed.*fix the underlying problem.*did not mark a retry as safe.*Hide Run activity.*session-84360d31/s);
  expect(host.readRun).toHaveBeenCalledExactlyOnceWith({ deploymentId: 'demo', issue: 42, runId });
  expect(openScreen).not.toHaveBeenCalled(); expect(host.readRuns).not.toHaveBeenCalled();
});

it('keeps PR checks on the reported run when a deep link focuses an earlier attempt', async () => {
  await open('runs', { prIdentity: { status: 'available', number: 15, url: explain.attempts[0].pr_url, source: 'receipt', runId },
    mergedReceipt: report({ review_rounds: 4 }) }, '11111111');
  expect(host.readRun).toHaveBeenCalledTimes(2);
  expect(text()).toMatch(/Review rounds: 4.*Head checks: pending.*Hide Run activity.*session-11111111/s);
  expect(text()).not.toContain('session-84360d31');
  await press('Hide Run activity'); expect(text()).not.toContain('session-11111111');
});

it('keeps the issue usable when explain is unavailable on open and repairs it on Refresh', async () => {
  host.explain.mockResolvedValueOnce({ ...available(null), state: 'unavailable', lastSuccessfulAt: null, problems: [{ source: 'orbi', code: 'rate_limited' }] });
  await open('issues');
  expect(text()).toMatch(/Status.*Restore builds.*Unavailable.*GitHub's limit was reached.*Wait for GitHub.*Refresh.*Progress.*Pull request.*Attempts unavailable/s);
  await press('Refresh selected issue');
  expect(text()).toContain('Waiting for'); expect(text()).not.toContain("GitHub's limit was reached. Retrying in a minute.");
});

it.each(['ai-fix-needed', 'ai-merged', 'ai-ready'])('keeps retained failures out of Needs you for %s', async label => {
  await open('issues', { failure: report({ outcome: 'fix_needed', reason_code: 'tests_failed', action_code: 'fix_ticket', retry_safe: false }) }, undefined, [label]);
  expect(text()).not.toContain('Needs you');
  await press('Show Diagnostics');
  expect(text()).toContain('tests_failed');
});

it.each([
  ['drop', "Don't resume", { ok: false, reason: 'failed', partial: 'in_progress_removed' }, 'Run dropped, but the issue is still queued. Tap Take out of queue to finish.'],
  ['hold', 'Hold merge', { ok: true }, 'Merge on hold.'],
  ['release', 'Release hold', { ok: true }, 'Merge hold released.'],
  ['approve', 'Approve checklist', { ok: true }, 'Checklist approved.'],
  ['unapprove', 'Remove approval', { ok: true }, 'Checklist approval removed.'],
  ['queue', 'Queue for Orbi', { ok: true }, 'Queued — Orbi will pick it up on its next check.'],
  ['unqueue', 'Take out of queue', { ok: true }, 'Taken out of the queue.'],
  ['retry', 'Retry', { ok: true }, 'Sent back to Orbi.'],
  ['queue', 'Queue for Orbi', { ok: false, reason: 'stale' }, 'This issue changed. Refreshing.'],
  ['retry', 'Retry', { ok: false, reason: 'failed', partial: 'blocked_removed' }, 'Blocked label removed, but re-queueing failed. Tap Queue for Orbi to finish.'],
  ['queue', 'Queue for Orbi', { ok: false, reason: 'forbidden' }, "Couldn't change labels: "],
] as const)('submits %s and refreshes detail: %j %j', async (action, label, result, message) => {
  host.relabel.mockResolvedValueOnce(result);
  await open('issues', {}, undefined, [], [action]);
  await press(label);
  expect(host.relabel).toHaveBeenCalledExactlyOnceWith({ deploymentId: 'demo', issue: 42, action });
  expect(host.readIssue).toHaveBeenCalledTimes(2);
  expect(host.explain).toHaveBeenCalledTimes(2);
  expect(text()).toContain(message);
});

const stop = { id: 'q1', summary: 'Choose API', question: 'Which?', decision_class: 'authority', options: [] };
it('confirms the consequence once and refreshes to the waiting message', async () => {
  const question = report({ ...stop, kind: 'choice', options: [{ label: 'Use REST', description: 'HTTP', recommended: true, consequence: 'Changes API' }] });
  await open('issues', { question });
  await press('Use REST'); expect(text()).toContain('Changes API'); expect(host.answer).not.toHaveBeenCalled();
  const detail = await host.readIssue.mock.results[0].value;
  host.readIssue.mockResolvedValue({ ...detail, data: { ...detail.data, answerPending: true, reports: { ...detail.data.reports, answer: report({ q: 'q1' }) } } });
  host.answer.mockResolvedValue({ ok: true }); await press('Confirm answer');
  expect(host.answer).toHaveBeenCalledExactlyOnceWith({ deploymentId: 'demo', issue: 42, questionId: 'q1', action: 'accept', value: 'Use REST' });
  expect(text()).toContain('Answered — Orbi acts on it at its next check (within about 5 minutes).');
});
it.each(['No', 'Decline…'])('%s requires a reason and cannot cancel a PR stage', async label => {
  await open('issues', { question: report({ ...stop, kind: 'confirm' }) }, undefined, ['ai-pr-opened']);
  expect(text()).not.toContain('Cancel delivery'); await press(label); await press('Send');
  expect(text()).not.toContain('Confirm answer');
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Reason' }).props.onChangeText('needs tests'));
  host.answer.mockResolvedValue({ ok: false, reason: 'stale' }); await press('Send'); await press('Confirm answer');
  expect(host.answer).toHaveBeenCalledExactlyOnceWith({ deploymentId: 'demo', issue: 42, questionId: 'q1', action: 'decline', reason: 'needs tests' });
  expect(text()).toContain('Question changed or already answered. Refresh the issue.');
});
it.each([
  ['text', 'Send', 'accept', 'Use HTTP'], ['confirm', 'Yes', 'accept', true], ['text', 'Cancel delivery', 'cancel', true],
] as const)('confirms %s via %s before submitting', async (kind, label, action, value) => {
  await open('issues', { question: report({ ...stop, kind }) });
  if (label === 'Send') {
    const field = renderer.root.findByProps({ accessibilityLabel: 'Answer' });
    expect(field.props.maxLength).toBe(2000);
    await act(async () => field.props.onChangeText(value));
  }
  await press(label); await press('Back'); expect(host.answer).not.toHaveBeenCalled();
  host.answer.mockResolvedValue({ ok: false, reason: 'logged_out' });
  await press(label); await press('Confirm answer');
  expect(host.answer).toHaveBeenCalledExactlyOnceWith({ deploymentId: 'demo', issue: 42, questionId: 'q1', action, value });
  expect(text()).toContain('Sign in to GitHub');
});

it.each([
  ['stop', 'Stop delivery', 'Stops within about a minute. Work already committed is pushed to the task branch; no pull request is opened.'],
  ['close', 'Close', 'Close #42?'],
])('confirms %s before writing and refreshes after a race', async (action, label, warning) => {
  host.relabel.mockResolvedValue({ ok: false, reason: 'stale' });
  await open('issues', {}, undefined, ['ai-in-progress'], [action]);
  await press(label); expect(text()).toContain(warning);
  await press('Back'); expect(host.relabel).not.toHaveBeenCalled();
  await press(label); await press('Confirm');
  expect(host.relabel).toHaveBeenCalledWith({ deploymentId: 'demo', issue: 42, action });
  expect(text()).toContain('This issue changed. Refreshing.');
  expect(host.readIssue).toHaveBeenCalledTimes(2); expect(host.explain).toHaveBeenCalledTimes(2);
});

it.each([
  ['succeeded', null, 'Added the criteria.'],
  ['failed', 'exit_1', "Couldn't add the criteria (exit_1)."],
  ['rejected', null, "Orbi didn't apply it."],
])('shows the proposal, runs amend and refreshes after %s', async (state, reason, message) => {
  const ticket = { command: 'amend', commentId: 7, updatedAt: now, lines: ['- Find by tag', '- Reload'] };
  await open('issues', {}, undefined, ['ai-needs-detail'], [], ticket);
  expect(text()).toContain('- Find by tag\n- Reload');
  host.command.mockResolvedValue({ jobId: 'job-3' });
  host.jobs.mockResolvedValue([{ id: 'job-3', issue: 42, action: 'ticket', command: 'amend', state, reason,
    changes: state === 'succeeded' ? ['## Acceptance', ...ticket.lines] : [] }]);
  if (state === 'succeeded') {
    const old = await host.readIssue.mock.results.at(-1)!.value;
    host.readIssue.mockResolvedValue(available({ ...old.data, ticket: undefined, issue: { ...old.data.issue, labels: [] } }));
  }
  await press('Add these criteria and start'); await settle(); await settle();
  expect(host.command).toHaveBeenCalledExactlyOnceWith({ deploymentId: 'demo', issue: 42, command: 'amend', expected: { commentId: 7, updatedAt: now } });
  expect(host.explain).toHaveBeenCalledTimes(2);
  expect(host.readIssue).toHaveBeenCalledTimes(2);
  expect(text()).toContain(message);
  if (state === 'succeeded') {
    expect(text()).toContain('## Acceptance');
    expect(text()).not.toContain('Add these criteria and start');
  } else expect(text()).not.toContain('Added the criteria.');
});
