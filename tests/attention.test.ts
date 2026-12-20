import { discoveryHost } from './helpers/discovery';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { afterEach, expect, it, vi } from 'vitest';
import contribute from '../index.server';
import { issuesGet } from '../shared/issues';
import { deploymentsList } from '../shared/common';
import { attentionList } from '../shared/attention';
import { ReadPorts } from '../server/read-ports';
import { GitHubReader } from '../server/github';
import { fixture } from './helpers/fixtures';

const issue = (number: number, name = 'ai-blocked') => ({ number, title: `Issue ${number}`, state: 'open',
  updated_at: new Date(Date.UTC(2026, 0, number)).toISOString(), labels: [{ name }] });
const response = (data: unknown, status = 200) => `HTTP/2.0 ${status} Status\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(data)}`;
function failure(reason_code: string, state?: string) {
  const block = (name: string, data: unknown) => `<!-- orbi:${name}:v1 ${JSON.stringify(data)} -->`;
  const failure = block('failure', { schema: 1, outcome: 'blocked', reason_code, action_code: 'fix_ticket', retry_safe: false });
  const base = state ? block('base-ci-red', { schema: 1, state, base_branch: 'main', base_sha: 'a'.repeat(40), pr: 42, failing_checks: ['test'] }) : '';
  const receipt = state === 'waiting' ? '\n\n<!-- orbi-base-ci-red-fix-issues scene=0123456789abcdef -->' : '';
  const footer = '\n\nNeed help? Join the Orbi community: https://t.me/+kJRTTpFGBRU0M2Y9\n\n<!-- runner=69e9cfe8 -->';
  return [{ id: 1, updated_at: issue(1).updated_at, user: { login: 'publisher-canary' },
    body: `<!-- orbi:run=86b57234 -->\n<!-- orbi:comment=failure -->\n${failure}${base ? `\n\nRepair instructions\n\n${base}${receipt}${footer}` : '\n'}` }];
}
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  vi.restoreAllMocks(); vi.unstubAllEnvs();
});
async function setup(rows: ReturnType<typeof issue>[], comments: Record<number, unknown[]> = {}) {
  const f = await fixture(); cleanups.push(f.cleanup);
  discoveryHost(f.entry);
  const handlers = new Map<unknown, (input: unknown) => Promise<unknown>>();
  cleanups.push(contribute({ handle: (contract: unknown, handler: (input: unknown) => Promise<unknown>) => {
    handlers.set(contract, handler);
  } } as unknown as PluginServerContext));
  let now = Date.now();
  vi.spyOn(ReadPorts.prototype, 'clock').mockImplementation(() => new Date(now));
  const reads: number[] = [];
  const process = vi.spyOn(ReadPorts.prototype, 'process').mockImplementation(async (_, op) => {
    if (op.kind === 'gh-api-get' && op.resource === 'issues' && op.state === 'open') return response(rows);
    if (op.kind === 'gh-api-get' && op.resource === 'comments') {
      reads.push(op.issue); return response(comments[op.issue] ?? []);
    }
    throw new Error('unexpected operation');
  });
  const list = async (deploymentId = 'demo') => attentionList.output.parse(await handlers.get(attentionList)!(attentionList.input.parse({ deploymentId })));
  return { list, reads, handlers, process, advance: (ms: number) => { now += ms; } };
}

it('only marks waiting and resuming base CI failures as recovering', async () => {
  const { list, reads } = await setup([issue(4, 'ai-fix-needed'), issue(5), issue(6), issue(7, 'ai-needs-detail'), issue(8), issue(9), issue(10), issue(11, 'ai-awaiting-merge')], {
    5: failure('provider_balance'), 6: failure('base_ci_red', 'waiting'), 8: failure('checks_permission_missing', 'waiting'),
    9: failure('base_ci_red', 'resuming'), 10: failure('base_ci_red', 'stale'),
  });
  const result = await list();
  expect(result).toMatchObject({ complete: true, problems: [], records: [
    { number: 11, label: 'ai-awaiting-merge', class: 'needs_you' }, { number: 10, class: 'needs_you' },
    { number: 9, class: 'recovering' }, { number: 8, class: 'needs_you', failure: { reason_code: 'checks_permission_missing' } },
    { number: 7, class: 'needs_you', label: 'ai-needs-detail', reportsRead: true, failure: null, question: null, questionUrl: null },
    { number: 6, class: 'recovering' }, { number: 5, class: 'needs_you', failure: { reason_code: 'provider_balance' } },
  ] });
  expect(reads).not.toContain(4);
  await expect(list('unknown')).rejects.toThrow('deployment_unavailable');
});

it('links the same trusted question from attention.list and issues.get', async () => {
  const [stop] = failure('pr_body_fixes_missing');
  const html_url = 'https://github.com/Example/project/issues/5#issuecomment-1';
  const prompt = { id: 'q1', summary: 'Missing reference', question: 'Which issue?' };
  const question = { schema: 1, decision_class: 'missing_info', question: prompt };
  const body = `${stop.body}<!-- orbi:question:v1 ${JSON.stringify(question)} -->`;
  const { list, handlers, process } = await setup([issue(5)], { 5: [{ ...stop, html_url, body }] });
  const [row] = (await list()).records;
  expect(row).toMatchObject({ question: { ...prompt, kind: 'text' }, questionUrl: html_url });
  expect(process).toHaveBeenCalledTimes(2);
  process.mockResolvedValueOnce(response(issue(5))).mockResolvedValueOnce(response([]));
  const detail = issuesGet.output.parse(await handlers.get(issuesGet)!({ deploymentId: 'demo', issue: 5 }));
  expect(detail.data?.reports).toMatchObject({ questionUrl: html_url, question: { status: 'available', data: row.question } });
});

it('keeps all candidates but spends the report budget newest first', async () => {
  const { list, reads } = await setup(Array.from({ length: 25 }, (_, i) => issue(i + 1)));
  const result = await list();
  expect(result).toMatchObject({ complete: false, problems: [{ code: 'read_limit', limit: 20 }] });
  expect(reads).toEqual(Array.from({ length: 20 }, (_, i) => 25 - i));
  expect(result.records).toHaveLength(25);
  for (const row of result.records.slice(20)) expect(row).toMatchObject({ reportsRead: false, failure: null, class: 'needs_you' });
});

it('reports incomplete scope and refreshes after the 30 second cache expires', async () => {
  const { list, process, advance } = await setup([issue(5)]);
  const scope = vi.spyOn(GitHubReader.prototype, 'listIssueScope');
  process.mockResolvedValueOnce(response({}, 401));
  const denied = await list();
  expect(denied).toMatchObject({ complete: false, problems: [{ code: 'auth_denied' }] });
  advance(29999); expect(await list()).toEqual(denied);
  expect(scope).toHaveBeenCalledTimes(1);
  advance(1); expect(await list()).toMatchObject({ complete: true, records: [{ number: 5 }] });
});

it('does not serve cached attention after discovery removes a family', async () => {
  const { list, handlers } = await setup([issue(5)]);
  expect((await list()).records).toHaveLength(1);
  vi.mocked(ReadPorts.prototype.hostInventory).mockResolvedValue('');
  await handlers.get(deploymentsList)!({ manualRefresh: true });
  await expect(list()).rejects.toThrow('deployment_unavailable');
});
