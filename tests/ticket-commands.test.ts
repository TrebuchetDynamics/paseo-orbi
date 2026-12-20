import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixture } from './helpers/fixtures';
import { discover } from './helpers/discovery';
import { GitHubReader } from '../server/github';
import { Jobs } from '../server/jobs';
import { jobsList, type TicketCommand } from '../shared/jobs';

const input = { deploymentId: 'demo', issue: 70, command: 'amend' } as const;
const updated_at = '2026-12-18T00:00:00Z';
const comment = (id: number, body: string, login = 'publisher-canary') => ({ id, updated_at, body, user: { login } });
const run = '<!-- orbi:run=abcd1234 -->';
const stop = `@author\n${run}\n<!-- orbi:clarify-stop:${'a'.repeat(64)} -->`;
const criteria = `${stop}\n<!-- orbi:suggestion:v1 kind=criteria -->\n- Find by tag\n- Reload\n<!-- /orbi/suggestion -->`;
let f: Awaited<ReturnType<typeof fixture>>, jobs: Jobs, github: GitHubReader;
let comments: ReturnType<typeof comment>[], issue: { body: string; labels: { name: string }[] };
beforeEach(async () => {
  f = await fixture();
  await writeFile(f.configPath, f.toml.replace('Example/project', 'Acme/app'));
  const config = await discover({ ...f.entry, repo: 'Acme/app' });
  jobs = new Jobs(config);
  issue = { body: '', labels: [{ name: 'ai-needs-detail' }] };
  comments = [comment(1, criteria)];
  github = new GitHubReader(config, { clock: () => new Date(), process: async (_, op) => {
    const data = 'resource' in op && op.resource === 'issue' ? { ...issue, number: 70, title: 'Tags', state: 'open', updated_at }
      : 'resource' in op && op.resource === 'comments' ? comments : [];
    return `HTTP/2 200\nX: y\n\n${JSON.stringify(data)}`;
  } });
  await mkdir(`${f.deployHome}/.orbi/bin`, { recursive: true });
});
afterEach(async () => { jobs.shutdown(); await f.cleanup(); });
async function executable(command: TicketCommand, code: number) {
  await writeFile(`${f.deployHome}/.orbi/bin/orbi`, `#!/usr/bin/env python3
import os,sys,time
assert os.getcwd() == '${f.deployHome}'
assert sys.argv == ['${f.deployHome}/.orbi/bin/orbi','${command.replace('_','-')}','--config','${f.configPath}','--repo','Acme/app','--issue','70'], sys.argv
print('SECRET')
time.sleep(.1)
sys.exit(${code})`, { mode: 0o700 });
}
async function finished() {
  await vi.waitFor(() => expect(jobs.list()[0].state).not.toBe('running'));
  const job = jobsList.output.parse(jobs.list())[0];
  expect(JSON.stringify(job)).not.toContain('SECRET');
  return job;
}
it('shows only the newest trusted stop, rechecks and serializes amend, then reads Acceptance', async () => {
  comments.push(comment(2, stop, 'stranger'));
  expect((await github.getIssue('demo', 70)).data?.ticket?.lines).toEqual(['- Find by tag', '- Reload']);
  await executable('amend', 0);
  expect(await jobs.ticket(input, github)).toHaveProperty('jobId');
  expect(await jobs.ticket(input, github)).toEqual({ refused: 'busy' });
  issue = { labels: [], body: '## Acceptance\n- Find by tag\n- Reload\n\n<!-- orbi:acceptance:v1 -->' };
  expect(await finished()).toMatchObject({ state: 'succeeded', changes: ['## Acceptance', '- Find by tag', '- Reload'] });
  expect((await github.getIssue('demo', 70)).data?.ticket).toBeUndefined();
});
it('refuses a different proposal even when the command still matches', async () => {
  await github.getIssue('demo', 70);
  comments.push(comment(2, criteria.replace('Reload', 'Export')));
  expect(await jobs.ticket(input, github)).toEqual({ refused: 'stale' });
  expect(jobs.list()).toEqual([]);
});
it('refuses a stale screen even if another reader has cached the new proposal', async () => {
  const { commentId, updatedAt } = (await github.getIssue('demo', 70)).data!.ticket!;
  comments.push(comment(2, criteria.replace('Reload', 'Export')));
  await github.ticketSnapshot('demo', 70);
  expect((await github.getIssue('demo', 70)).data?.ticket?.commentId).toBe(2);
  expect(await jobs.ticket({ ...input, expected: { commentId, updatedAt } }, github)).toEqual({ refused: 'stale' });
  expect(jobs.list()).toEqual([]);
});
it('never revives an older edited proposal, untrusted stop or already applied amend', async () => {
  await github.getIssue('demo', 70);
  comments[0].updated_at = '2026-12-19T00:00:00Z';
  comments.push(comment(2, stop));
  expect(await jobs.ticket(input, github)).toEqual({ refused: 'stale' });
  comments = [comment(3, criteria, 'stranger')];
  expect(await jobs.ticket(input, github)).toEqual({ refused: 'stale' });
  comments = [comment(4, criteria)]; issue.body = '<!-- orbi:acceptance:v1 -->';
  expect(await jobs.ticket(input, github)).toEqual({ refused: 'stale' });
});
it.each(['split', 'fix_base'] as const)('runs %s and shows only receipt issues', async command => {
  if (command === 'split') comments = [comment(1, `${stop}\n<!-- orbi:suggestion:v1 kind=split -->\n1. Tags\n   Acceptance: Find by tag\n<!-- /orbi/suggestion -->`)];
  else {
    issue.labels = [{ name: 'ai-blocked' }];
    comments = [comment(1, `${run}\n<!-- orbi:comment=failure -->\n<!-- orbi:failure:v1 {"schema":1,"outcome":"blocked","reason_code":"base_ci_red","action_code":"requeue","retry_safe":false} -->\n\n<!-- orbi:base-ci-red:v1 {"schema":1,"state":"waiting","base_branch":"main","base_sha":"abc1234","pr":123,"failing_checks":["test"]} -->`)];
  }
  expect((await github.getIssue('demo', 70)).data?.ticket?.command).toBe(command);
  await executable(command, 0);
  expect(await jobs.ticket({ ...input, command }, github)).toHaveProperty('jobId');
  comments.push(comment(2, `${command === 'split' ? '-' : 'created'} #71 Tags\n\n<!-- orbi-${command}-command comment=cli -->`));
  expect(await finished()).toMatchObject({ state: 'succeeded', changes: ['#71'] });
  if (command === 'fix_base') {
    comments.push(comment(3, comments[0].body.replace('waiting', 'merged')));
    expect(await jobs.ticket({ ...input, command }, github)).toEqual({ refused: 'stale' });
  }
});
it.each([['', 'failed', 'exit_1'], ['-rejected', 'rejected', null], ['-failed step=write the body', 'failed', 'write the body']])('classifies exit 1 from new receipts only: %s', async (suffix, state, reason) => {
  comments.push(comment(2, '<!-- orbi-amend-command-rejected comment=old -->'));
  await executable('amend', 1);
  expect(await jobs.ticket(input, github)).toHaveProperty('jobId');
  if (suffix) comments.push(comment(3, `<!-- orbi-amend-command${suffix} comment=cli -->\n\n<!-- runner=abc -->`));
  comments.push(comment(4, '<!-- orbi-amend-command-rejected comment=other -->', 'stranger'));
  expect(await finished()).toMatchObject({ state, reason });
});
