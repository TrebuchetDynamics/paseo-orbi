import { expect, it, vi } from 'vitest';
import { GitHubReader } from '../server/github';
import { ReadPorts } from '../server/read-ports';
import type { ConfigRepository } from '../server/config';
import type { RelabelAction } from '../shared/issues';

const live = { code: 'held_by_live_runner', slot: 1 };
function setup(number: number, names: string[], reasons: object[] = []) {
  const repo = 'Acme/app', path = `repos/${repo}/issues/${number}`;
  const labels = { queue: 'ai-ready', in_progress: 'ai-in-progress', blocked: 'ai-blocked', epic: 'ai-epic', priority: 'urgent',
    awaiting_merge: 'ai-awaiting-merge', human_review: 'ai-human-review', fix_needed: 'ai-fix-needed', pr_opened: 'ai-pr-opened' };
  const repository = { resolve: () => ({ repo, trustedPublisherLogins: [], labels }) } as unknown as ConfigRepository;
  const ports = new ReadPorts(repository);
  const issue = { number, state: 'open', title: 'Scratch', updated_at: '2026-01-01T00:00:00Z', labels: names.map(name => ({ name })) };
  const resume = { state: 'running', reasons, keep: { pr_url: null, worktree: true } };
  vi.spyOn(ports.orbi, 'run').mockImplementation(async (_, command) => ({ ok: true, data: command.kind === 'explain'
    ? { version: 3, repo, issue, resume, claim: null, attempts: [] }
    : { version: 1, repositories: [{ repo, keys: {}, policy: { state: 'absent' } }] } }));
  const writes: string[][] = [];
  vi.spyOn(ports['operations'], 'run').mockImplementation(async (cmd, args) => {
    if (args[1] === '--method') {
      writes.push([cmd, ...args]);
      if (args.at(-1)?.endsWith('/ai-ready')) throw Error('failed');
      return '{}';
    }
    return `HTTP/2 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(args.at(-1) === path ? issue : [])}`;
  });
  const reader = new GitHubReader(repository, ports);
  return { issue, resume, writes, get: async () => (await reader.getIssue('demo', number)).data?.actions,
    change: (action: RelabelAction) => reader.relabel('demo', number, action) };
}

it('stops a live delivery, never closes it as completed, and rejects a lost runner', async () => {
  const f = setup(60, ['ai-in-progress'], [live]);
  expect(await f.get()).toEqual(['stop', 'priority']);
  expect(await f.change('close')).toEqual({ ok: false, reason: 'stale' });
  f.resume.reasons = [];
  expect(await f.change('stop')).toEqual({ ok: false, reason: 'stale' });
  expect(f.writes).toEqual([]);
  f.resume.reasons = [live];
  expect(await f.change('stop')).toEqual({ ok: true });
  expect(f.writes).toEqual([['gh', 'api', '--method', 'PATCH', 'repos/Acme/app/issues/60', '-f', 'state=closed', '-f', 'state_reason=not_planned']]);
});
it('drops progress first and reports a failed queue removal', async () => {
  const f = setup(61, ['ai-in-progress']);
  expect(await f.get()).toContain('drop'); expect(await f.get()).not.toContain('stop');
  expect(await f.change('drop')).toEqual({ ok: true });
  expect(f.writes).toHaveLength(1);
  f.issue.labels.push({ name: 'ai-ready' });
  expect(await f.change('drop')).toEqual({ ok: false, reason: 'failed', partial: 'in_progress_removed' });
  expect(f.writes.slice(1)).toEqual(['ai-in-progress', 'ai-ready'].map(name => ['gh', 'api', '--method', 'DELETE', `repos/Acme/app/issues/61/labels/${name}`]));
});
it.each(['ai-pr-opened', 'ai-fix-needed', 'ai-awaiting-merge'])('holds and releases %s without retry', async stage => {
  const f = setup(stage === 'ai-fix-needed' ? 66 : 62, [stage]);
  expect(await f.get()).toContain('hold');
  expect(await f.change('hold')).toEqual({ ok: true });
  f.issue.labels.push({ name: 'ai-blocked' });
  expect(await f.get()).toEqual(['release', 'priority', 'close']);
  expect(await f.change('retry')).toEqual({ ok: false, reason: 'stale' });
  expect(await f.change('release')).toEqual({ ok: true });
  expect(f.writes.map(args => args.at(-1))).toEqual(['labels[]=ai-blocked', expect.stringMatching(/\/labels\/ai-blocked$/)]);
});
it('requires human review wait to approve and removes approval by role', async () => {
  const f = setup(63, [], [{ code: 'scene_human_review_wait' }]);
  expect(await f.get()).toContain('approve');
  f.resume.reasons = [];
  expect(await f.change('approve')).toEqual({ ok: false, reason: 'stale' });
  expect(await f.get()).not.toContain('approve');
  f.resume.reasons = [{ code: 'scene_human_review_wait' }];
  await f.change('approve'); f.issue.labels.push({ name: 'ai-human-review' });
  expect(await f.get()).toContain('unapprove'); await f.change('unapprove');
  expect(f.writes.map(args => args.at(-1))).toEqual(['labels[]=ai-human-review', 'repos/Acme/app/issues/63/labels/ai-human-review']);
});
it('toggles configured priority except on epics and rechecks issue state for close/reopen', async () => {
  const f = setup(64, []);
  await f.change('priority'); f.issue.labels.push({ name: 'urgent' });
  expect(await f.get()).toContain('unpriority'); await f.change('unpriority');
  f.issue.labels.push({ name: 'ai-epic' }); expect(await f.get()).toEqual(['close']);
  await f.change('close'); f.issue.state = 'closed';
  expect(await f.get()).toEqual(['reopen']);
  expect(await f.change('close')).toEqual({ ok: false, reason: 'stale' });
  await f.change('reopen');
  expect(f.writes.map(args => args.slice(3))).toEqual([
    ['POST', 'repos/Acme/app/issues/64/labels', '-f', 'labels[]=urgent'], ['DELETE', 'repos/Acme/app/issues/64/labels/urgent'],
    ['PATCH', 'repos/Acme/app/issues/64', '-f', 'state=closed', '-f', 'state_reason=completed'], ['PATCH', 'repos/Acme/app/issues/64', '-f', 'state=open'],
  ]);
});
it('does not mistake another executor or invalid explanation for interruption', async () => {
  const f = setup(65, ['ai-in-progress'], [{ code: 'other_executor_live', by: 'alice', run: '12345678' }]);
  expect(await f.get()).toEqual(['priority', 'close']);
  f.resume.reasons = [{ code: 'held_by_live_runner' }];
  for (const action of ['drop', 'stop', 'close'] as const) expect((await f.change(action)).ok).toBe(false);
  expect(f.writes).toEqual([]);
});
