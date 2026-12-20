import { expect, it, vi } from 'vitest';
import { GitHubReader } from '../server/github';
import { githubLogin } from '../server/github-account';
import { ReadPorts } from '../server/read-ports';
import type { ConfigRepository } from '../server/config';
import { issuesAnswer } from '../shared/issues';

vi.mock('../server/github-account', () => ({ githubLogin: vi.fn(async () => 'octo') }));
const input = { deploymentId: 'demo', issue: 50, questionId: 'q1' };
const accept = { ...input, action: 'accept' as const, value: 'Use REST' };
function setup(kind = 'choice') {
  const labels = { blocked: 'ai-blocked', queue: 'ai-ready', pr_opened: 'ai-pr-opened' };
  const repository = { resolve: () => ({ repo: 'Acme/app', trustedPublisherLogins: ['octo'], labels }) } as unknown as ConfigRepository;
  const ports = new ReadPorts(repository);
  vi.spyOn(ports.orbi, 'run').mockResolvedValue({ ok: true, data: { version: 1, repositories: [{ repo: 'Acme/app', keys: {}, policy: { state: 'absent' } }] } });
  const updated_at = '2026-01-01T00:00:00Z', user = { login: 'octo' };
  const issue = { number: 50, title: 'API', state: 'open', updated_at, labels: [{ name: labels.blocked }] };
  const options = [{ label: 'Use REST', description: 'HTTP', action: 'amend_requeue', recommended: true, reason: 'Simple' },
    { label: 'Drop it', description: 'Stop', action: 'close_all' }, { label: 'a > b', description: 'Compare', action: 'amend_requeue' }];
  const question = { id: 'q1', summary: 'API', question: 'Which?', kind, ...(kind === 'choice' ? { options } : kind === 'confirm' ? { action: 'close_all' } : {}) };
  const writes: string[][] = [];
  vi.spyOn(ports['operations'], 'run').mockImplementation(async (command, args) => {
    if (args[1] === '--method') { writes.push([command, ...args]); return '{}'; }
    const body = `<!-- orbi:run=84360d31 -->\n<!-- orbi:comment=failure -->\n<!-- orbi:question:v1 ${JSON.stringify({ schema: 1, decision_class: 'authority', question })} -->`;
    const comments = [{ id: 1, updated_at, user, body }, ...writes.map((argv, i) => ({ id: i + 2, updated_at, user, body: argv.at(-1)!.slice(5) }))];
    const path = args.at(-1)!;
    return `HTTP/2 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(path.endsWith('/issues/50') ? issue : path.includes('/comments?') ? comments : [])}`;
  });
  const reader = new GitHubReader(repository, ports);
  return { reader, question, issue, writes, get: async () => (await reader.getIssue('demo', 50)).data! };
}

it.each([
  ['choice', 'accept', 'Use REST'], ['choice', 'accept', 'a > b'], ['text', 'accept', 'line\ntwo -->'],
  ['confirm', 'accept', true], ['choice', 'decline', 'needs tests'], ['confirm', 'decline', 'needs tests'], ['text', 'cancel', true],
] as const)('round trips %s %s %s through issues.get', async (kind, action, value) => {
  const f = setup(kind);
  expect((await f.get()).reports.answer.status).toBe('missing');
  const reason = action === 'decline' ? { reason: value } : {};
  const request = issuesAnswer.input.parse({ ...input, action, ...(action === 'decline' ? reason : { value }) });
  expect(await f.reader.answer(request)).toEqual({ ok: true });
  const record = { q: 'q1', action, value, by: 'octo' };
  const json = JSON.stringify({ ...record, ...reason }).replaceAll('>', '\\u003e');
  expect(f.writes).toEqual([['gh', 'api', '--method', 'POST', 'repos/Acme/app/issues/50/comments', '-f', `body=<!-- orbi:answer:v1 ${json} -->\n\nAnswered from Paseo: ${value === true ? action === 'cancel' ? 'Cancel delivery' : 'Yes' : value}`]]);
  expect(await f.get()).toMatchObject({ answerPending: true, reports: { answer: { status: 'available', data: record } } });
  expect(await f.reader.answer(request)).toEqual({ ok: false, reason: 'stale' });
  f.issue.labels = [{ name: 'ai-pr-opened' }];
  expect((await f.get()).answerPending).toBe(false);
  expect(f.writes).toHaveLength(1);
});
it('rejects stale, unauthorized and invalid answers without writing', async () => {
  const f = setup(); await f.get();
  vi.mocked(githubLogin).mockResolvedValueOnce(null);
  expect(await f.reader.answer(accept)).toEqual({ ok: false, reason: 'logged_out' });
  expect(await f.reader.answer({ ...accept, value: 'unknown' })).toMatchObject({ ok: false });
  expect(await f.reader.answer({ ...input, action: 'decline', reason: ' ' })).toMatchObject({ ok: false });
  f.issue.labels = [{ name: 'ai-pr-opened' }];
  expect(await f.reader.answer({ ...input, action: 'cancel' })).toEqual({ ok: false, reason: 'stale' });
  await f.get(); f.question.id = 'q2';
  expect(await f.reader.answer(accept)).toEqual({ ok: false, reason: 'stale' });
  expect(issuesAnswer.input.safeParse({ ...accept, value: 'x'.repeat(2001) }).success).toBe(false);
  expect(f.writes).toEqual([]);
});

it('does not post competing answers from overlapping confirmations', async () => {
  const f = setup();
  const results = await Promise.all([f.reader.answer(accept), f.reader.answer({ ...accept, value: 'Drop it' })]);
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(f.writes).toHaveLength(1);
  expect((await f.get()).reports.answer).toMatchObject({ status: 'available', data: { q: 'q1', value: 'Use REST' } });
});
