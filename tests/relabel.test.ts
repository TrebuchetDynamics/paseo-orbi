import { expect, it, vi } from 'vitest';
import { GitHubReader } from '../server/github';
import { LabelError, ReadPorts } from '../server/read-ports';
import type { ConfigRepository } from '../server/config';
import { issuesRelabel } from '../shared/issues';

const repo = 'Acme/app', updated_at = '2026-01-01T00:00:00Z';
const roles = { queue: 'ai-ready', in_progress: 'ai-in-progress', blocked: 'ai-blocked', merged: 'ai-merged', epic: 'ai-epic',
  awaiting_merge: 'ai-awaiting-merge', needs_detail: 'ai-needs-detail', human_review: 'ai-human-review', fix_needed: 'ai-fix-needed', pr_opened: 'ai-pr-opened' };
function setup(number = 42, names: string[] = [], dispatch?: string) {
  const labels = { ...roles };
  const repository = { resolve: () => ({ repo, trustedPublisherLogins: ['runner'], labels }) } as unknown as ConfigRepository;
  const ports = new ReadPorts(repository);
  const keys = dispatch ? { dispatch_label: { value: dispatch, source: 'repository' } } : {};
  vi.spyOn(ports.orbi, 'run').mockResolvedValue({ ok: true, data: { version: 1, repositories: [{ repo, keys, policy: { state: 'absent' } }] } });
  const issue = { number, title: 'Example', state: 'open', updated_at, labels: names.map(name => ({ name })) };
  const state = { issue, comments: [] as unknown[], pulls: [] as unknown[], status: 200 };
  const run = vi.fn(async (_command: string, args: string[]) => {
    if (args[1] === '--method') {
      if (args[2] === 'POST' && state.status !== 200) throw new Error('write failed');
      return '[]';
    }
    const path = args.at(-1)!;
    const body = path.endsWith(`/issues/${number}`) ? issue : path.includes('/comments?') ? state.comments : path.includes('/pulls?') ? state.pulls : [];
    return `HTTP/2 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body)}`;
  });
  vi.spyOn(ports['operations'], 'run').mockImplementation(run);
  const reader = new GitHubReader(repository, ports);
  const writes = () => run.mock.calls.filter(([, args]) => args[1] === '--method').map(([command, args]) => [command, args]);
  return { reader, state, run, writes, labels, ports, get: async () => (await reader.getIssue('demo', number)).data?.actions,
    change: (action: 'queue' | 'retry' | 'unqueue') => reader.relabel('demo', number, action) };
}

it.each([undefined, 'bot-queue', 'queue / now'])('uses the exact effective dispatch label %s and invalidates detail', async dispatch => {
  const f = setup(42, [], dispatch), name = dispatch ?? roles.queue;
  expect(await f.get()).toEqual(['queue']);
  expect(await f.change('queue')).toEqual({ ok: true });
  f.state.issue.labels.push({ name });
  expect(await f.get()).toEqual(['unqueue']);
  expect(await f.change('unqueue')).toEqual({ ok: true });
  expect(f.writes()).toEqual([
    ['gh', ['api', '--method', 'POST', 'repos/Acme/app/issues/42/labels', '-f', `labels[]=${name}`]],
    ['gh', ['api', '--method', 'DELETE', `repos/Acme/app/issues/42/labels/${encodeURIComponent(name)}`]],
  ]);
});
it.each(Object.values(roles))('refuses a stale queue on %s even with cached eligibility', async name => {
  const f = setup(); expect(await f.get()).toEqual(['queue']);
  f.state.issue.labels.push({ name });
  expect(await f.change('queue')).toEqual({ ok: false, reason: 'stale' });
  expect(await f.get()).not.toContain('queue'); expect(f.writes()).toEqual([]);
});
it.each([true, false])('selects retry destination before removing blocked (PR: %s)', async open => {
  const f = setup(43, ['ai-blocked']); if (open) f.state.pulls.push({ number: 7 });
  expect(await f.get()).toEqual(['retry']);
  expect(await f.change('retry')).toEqual({ ok: true });
  expect(f.run.mock.calls.some(([, args]) => args.at(-1) === 'repos/Acme/app/pulls?state=open&head=Acme:orbi/Acme-app-issue-43')).toBe(true);
  expect(f.writes()).toEqual([
    ['gh', ['api', '--method', 'DELETE', 'repos/Acme/app/issues/43/labels/ai-blocked']],
    ['gh', ['api', '--method', 'POST', 'repos/Acme/app/issues/43/labels', '-f', open ? 'labels[]=ai-fix-needed' : 'labels[]=ai-ready']],
  ]);
});
it('rechecks trusted stop questions even when reports are cached', async () => {
  const f = setup(44, ['ai-blocked']); expect(await f.get()).toEqual(['retry']);
  const question = { schema: 1, decision_class: 'missing_info', question: { id: 'q', summary: 'Choose', question: 'Which?' } };
  f.state.comments.push({ id: 1, updated_at, user: { login: 'runner' }, body: `<!-- orbi:run=11111111 -->\n<!-- orbi:comment=failure -->\n<!-- orbi:question:v1 ${JSON.stringify(question)} -->` });
  expect(await f.change('retry')).toEqual({ ok: false, reason: 'stale' });
  expect(await f.get()).toEqual([]); expect(f.writes()).toEqual([]);
});
it('returns the partial outcome only after removing blocked', async () => {
  const f = setup(43, ['ai-blocked']); f.state.status = 500;
  expect(await f.change('retry')).toEqual({ ok: false, reason: 'failed', partial: 'blocked_removed' });
  expect(f.writes()).toHaveLength(2);
});
it('rejects arbitrary labels and other actions at the RPC', () => {
  const input = { deploymentId: 'demo', issue: 42, action: 'queue' };
  expect(issuesRelabel.input.parse(input)).toEqual(input);
  expect(() => issuesRelabel.input.parse({ ...input, label: 'p0' })).toThrow();
  expect(() => issuesRelabel.input.parse({ ...input, action: 'close' })).toThrow();
});
it.each(['rate_limited', 'forbidden'] as const)('reports %s and pauses only for rate limits', async reason => {
  const f = setup();
  vi.spyOn(f.ports, 'changeLabel').mockRejectedValueOnce(new LabelError(reason));
  expect(await f.change('queue')).toEqual({ ok: false, reason });
  expect(await f.change('queue')).toEqual(reason === 'rate_limited' ? { ok: false, reason } : { ok: true });
});
it('uses discovered roles, not default literals, for eligibility and recovery', async () => {
  const f = setup(43, ['stuck']);
  f.labels.blocked = 'stuck'; f.labels.fix_needed = 'repair'; f.state.pulls.push({ number: 7 });
  expect(await f.get()).toEqual(['retry']);
  expect(await f.change('retry')).toEqual({ ok: true });
  expect(f.writes().map(([, args]) => args.at(-1))).toEqual(['repos/Acme/app/issues/43/labels/stuck', 'labels[]=repair']);
});
it('refuses closed issues, missing dispatch, and missing blocked without further reads', async () => {
  const f = setup(); f.state.issue.state = 'closed';
  for (const action of ['queue', 'unqueue', 'retry'] as const) {
    expect(await f.change(action)).toEqual({ ok: false, reason: 'stale' });
  }
  expect(f.run).toHaveBeenCalledTimes(3); expect(f.writes()).toEqual([]);
});
it('keeps blocked when the PR lookup fails', async () => {
  const f = setup(43, ['ai-blocked']); f.state.pulls.push({ error: 'invalid response' });
  expect(await f.change('retry')).toEqual({ ok: false, reason: 'failed' });
  expect(f.writes()).toEqual([]);
});
it('refuses retry when the comment scan is incomplete', async () => {
  const f = setup(43, ['ai-blocked']); f.state.comments.push({});
  expect(await f.get()).toEqual([]);
  expect(await f.change('retry')).toEqual({ ok: false, reason: 'failed' });
  expect(f.writes()).toEqual([]);
});
it('does not substitute the queue role when rechecking an override fails', async () => {
  const f = setup(42, [], 'bot-queue');
  expect(await f.get()).toEqual(['queue']);
  vi.mocked(f.ports.orbi.run).mockResolvedValueOnce({ ok: false, problem: { source: 'orbi', code: 'process_failed' } });
  expect(await f.change('queue')).toEqual({ ok: false, reason: 'failed' });
  expect(f.writes()).toEqual([]);
});
