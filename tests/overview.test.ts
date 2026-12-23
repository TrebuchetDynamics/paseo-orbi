import { readFile, writeFile } from 'node:fs/promises';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { afterEach, expect, it, vi } from 'vitest';
import contribute from '../index.server';
import { OrbiCli } from '../server/orbi-cli';
import { ReadPorts } from '../server/read-ports';
import { issuesAnswer } from '../shared/issues';
import { homeOverview } from '../shared/overview';
import { discoveryHost } from './helpers/discovery';
import { fixture } from './helpers/fixtures';

const repos = ['TrebuchetDynamics/alpaca-sentinel-trader', 'XelHaku/arenaton', 'TrebuchetDynamics/fecim-lattice-tools',
  'TrebuchetDynamics/fractal-forge', 'XelHaku/generator-tridi', 'XelHaku/geometry-first', 'TrebuchetDynamics/kit', 'XelHaku/luma',
  'gabrielburnessalazar-arch/octavio-javascript-game', 'TrebuchetDynamics/paseo-orbi', 'XelHaku/portal-crazy',
  'TrebuchetDynamics/research-forge', 'XelHaku/sdrhf', 'XelHaku/teofractal'];
const http = (body: unknown, code = 200) => `HTTP/2 ${code} Status\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body)}`;
const item = (number: number, name = 'ai-blocked', repo = repos[4]) => ({ number, title: `Issue ${number}`, labels: [{ name }],
  repository_url: `https://api.github.com/repos/${repo.toLowerCase()}`, state: 'open', updated_at: new Date(2026, 0, number).toISOString() });
const cleanups: (() => unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); vi.restoreAllMocks(); });
async function setup(custom = false) {
  const f = await fixture(); cleanups.push(f.cleanup);
  const other = custom ? await fixture() : f;
  if (custom) {
    cleanups.push(other.cleanup);
    await writeFile(other.labelsPath, (await readFile(other.labelsPath, 'utf8')).replace('ai-blocked', 'ask-owner'));
  }
  const entries = await Promise.all(repos.map(async repo => {
    const id = repo.split('/')[1], configPath = `${repo === repos[4] ? other.root : f.root}/${id}.toml`;
    await writeFile(configPath, f.toml.replace('Example/project', repo).replace('"demo"', `"${id}"`));
    return { ...f.entry, repo, id, configPath };
  }));
  discoveryHost(...entries);
  let now = Date.now();
  vi.spyOn(ReadPorts.prototype, 'clock').mockImplementation(() => new Date(now));
  const inventory = vi.mocked(ReadPorts.prototype.hostInventory).mockImplementation(async source => entries.map(({ id }) => source === 'installed'
    ? `orbi-${id}@.service enabled` : `orbi-${id}@1.service loaded ${['arenaton', 'luma'].includes(id) ? 'active running' : 'inactive dead'}`).join('\n'));
  const status = vi.spyOn(OrbiCli.prototype, 'run').mockImplementation(async id => {
    const repo = entries.find(e => e.id === id)!.repo, number = id === 'arenaton' ? 599 : 33;
    return { ok: true, data: { version: 1, capacity: 1, slots: [{ slot: 1, held: true, repo, issue: number, pid: 123 }],
      repositories: [{ repo, base: { branch: 'main', sha: null }, confirmed: null, ready: null, result: null,
        active: [{ number, title: id, state: 'open', url: '', labels: [], observations: [] }] }] } };
  });
  const needs = [255, 250, 248].map(n => item(n));
  const merged = Array.from({ length: 10 }, (_, i) => ({ ...item(i + 1, 'ai-merged'), closed_at: item(i + 1).updated_at, state: 'closed' }));
  const queued = [1, 2].map(n => item(n, 'ai-ready', repos[1]));
  const search = vi.spyOn(ReadPorts.prototype, 'search').mockImplementation(async q => {
    const rows = q.includes('label:"ai-merged"') ? merged : q.includes('label:"ai-ready"') ? queued : needs;
    const items = rows.filter(row => q.toLowerCase().split(' ').includes(`repo:${row.repository_url.split('/repos/')[1]}`));
    return http({ items, total_count: items.length, incomplete_results: false });
  });
  const question = { id: 'q1', summary: 'API', question: 'Which?', kind: 'text' };
  const body = `<!-- orbi:run=84360d31 -->\n<!-- orbi:comment=failure -->\n<!-- orbi:question:v1 ${JSON.stringify({ schema: 1, decision_class: 'authority', question })} -->`;
  const comments = [body];
  vi.spyOn(ReadPorts.prototype, 'postAnswer').mockImplementation(async (_, __, ___, reply) => { comments.push(reply); });
  const reads = vi.spyOn(ReadPorts.prototype, 'process').mockImplementation(async (_, op) => {
    if (op.kind === 'gh-api-get' && op.resource === 'issue') return http(needs[0]);
    if (op.kind !== 'gh-api-get' || op.resource !== 'comments') throw new Error('unexpected scan');
    return http(op.issue === 255 ? comments.map((body, i) => ({ body, id: i + 1, updated_at: needs[0].updated_at, user: { login: 'publisher-canary' } })) : []);
  });
  const handlers = new Map<unknown, (input: unknown) => Promise<unknown>>();
  cleanups.push(contribute({ handle: handlers.set.bind(handlers) } as unknown as PluginServerContext));
  const read = async (manualRefresh = false) => homeOverview.output.parse(await handlers.get(homeOverview)!(homeOverview.input.parse({ manualRefresh })));
  return { read, inventory, search, reads, status, needs, comments, advance: (ms: number) => { now += ms; }, answer: () => handlers.get(issuesAnswer)!({ deploymentId: 'generator-tridi', issue: 255, questionId: 'q1', action: 'accept', value: 'REST' }) };
}

it('serves BlueBlack once, refreshes changed reports only and invalidates a successful answer despite search lag', async () => {
  const f = await setup();
  const result = await f.read();
  expect(result.repos).toHaveLength(14);
  expect(result.needsYou.map(r => [r.repoLabel, r.number])).toEqual([255, 250, 248].map(n => ['generator-tridi', n]));
  expect(result.needsYou[0]).toMatchObject({ reason: { labelRole: 'blocked', question: { id: 'q1' } }, answered: false });
  expect(result.running).toMatchObject([{ repoLabel: 'arenaton', slot: 1, issue: { number: 599 } }, { repoLabel: 'luma', slot: 1, issue: { number: 33 } }]);
  expect(result.repos.find(r => r.label === 'arenaton')).toMatchObject({ queued: 2, running: 1 });
  expect(result.merged.map(r => r.number)).toEqual([10,9,8,7,6,5,4,3,2,1]);
  expect(f.search.mock.calls.length).toBeLessThanOrEqual(9);
  for (const [q, size] of f.search.mock.calls) {
    expect(q.length).toBeLessThanOrEqual(256);
    expect(q).toMatch(/^is:issue is:(open label:"ai-blocked","ai-needs-detail","ai-awaiting-merge"|closed label:"ai-merged"|open label:"ai-ready") repo:/);
    expect(size).toBe(q.includes('ai-merged') ? 10 : 100);
  }
  expect(f.status).toHaveBeenCalledTimes(2);
  vi.clearAllMocks(); expect(await f.read()).toEqual(result);
  for (const spy of [f.search, f.inventory, f.reads, f.status]) expect(spy).not.toHaveBeenCalled();
  await f.read(true); expect(f.search).toHaveBeenCalled(); expect(f.reads).not.toHaveBeenCalled();
  f.search.mockClear(); f.advance(60000);
  await f.read(); expect(f.search).toHaveBeenCalled(); expect(f.reads).not.toHaveBeenCalled();
  f.needs[1].updated_at = item(251).updated_at;
  await f.read(true); expect(f.reads).toHaveBeenCalledTimes(1);
  expect(await f.answer()).toEqual({ ok: true }); f.reads.mockClear();
  expect((await f.read()).needsYou[0].answered).toBe(true);
  expect(f.reads).toHaveBeenCalledTimes(1);
});

it('pauses only search on 403, including manual refresh, without hiding active slots', async () => {
  const f = await setup(); f.search.mockResolvedValueOnce(http({ message: 'API rate limit exceeded' }, 403));
  f.status.mockResolvedValue({ ok: false, problem: { source: 'orbi', code: 'process_failed' } });
  const result = await f.read();
  expect(result.sections.needsYou).toMatchObject({ state: 'unavailable', problems: [{ source: 'github', code: 'rate_limited' }] });
  expect(result.running[0]).toEqual({ deploymentId: 'arenaton', repoLabel: 'arenaton', slot: 1 });
  expect(f.search).toHaveBeenCalledTimes(1);
  f.search.mockClear(); await f.read(true); expect(f.search).not.toHaveBeenCalled();
  f.advance(60000); expect((await f.read(true)).sections.needsYou.state).toBe('available');
});

it('retries incomplete comments, omits waiting merges and reads every report', async () => {
  const f = await setup();
  f.needs.push(item(256, 'ai-awaiting-merge'), ...Array.from({ length: 18 }, (_, i) => item(i + 1)));
  f.reads.mockResolvedValueOnce(http([])).mockResolvedValueOnce(http({}, 500));
  const a = await f.read();
  expect(a.needsYou.map(r => r.number)).not.toContain(256);
  expect(a.sections.needsYou.state).toBe('partial');
  expect(f.reads).toHaveBeenCalledTimes(22);
  expect(f.reads.mock.calls.at(-1)?.[1]).toMatchObject({ resource: 'comments', issue: 1 });
  f.reads.mockClear();
  const b = await f.read(true);
  expect(f.reads).toHaveBeenCalledTimes(1);
  expect(b.needsYou[0].reason.question?.id).toBe('q1');
});

it('keeps truncated counts local to the affected chunk and exposes incomplete results', async () => {
  const f = await setup();
  f.search.mockImplementation(async q => {
    const truncated = q.includes('ai-ready') && q.includes(repos[1]);
    const items = truncated ? Array.from({ length: 100 }, (_, i) => item(i + 1, 'ai-ready', repos[1])) : [];
    return http({ items, total_count: truncated ? 103 : 0, incomplete_results: q.includes('ai-merged') });
  });
  const result = await f.read();
  expect(result.sections.queued.state).toBe('partial');
  expect(result.sections.merged.state).toBe('partial');
  expect(result.repos.find(r => r.repo === repos[1])?.queued).toBe('100+');
  expect(result.repos.find(r => r.repo === repos[0])?.queued).toBe('0+');
  expect(result.repos.find(r => r.repo === repos[13])?.queued).toBe(0);
});

it('groups configured roles and projects only the public failure fields for a recovering issue', async () => {
  const f = await setup(true);
  f.needs[0].labels = [{ name: 'ask-owner' }];
  const failure = { schema: 1, outcome: 'blocked', reason_code: 'base_ci_red', action_code: 'fix_ticket', retry_safe: false };
  const base = { schema: 1, state: 'resuming', base_branch: 'main', base_sha: 'a'.repeat(40), pr: 42, failing_checks: ['test'] };
  f.comments[0] = `<!-- orbi:run=84360d31 -->\n<!-- orbi:comment=failure -->\n<!-- orbi:failure:v1 ${JSON.stringify(failure)} -->\n\nRepair instructions\n\n<!-- orbi:base-ci-red:v1 ${JSON.stringify(base)} -->`;
  const result = await f.read();
  expect(f.search.mock.calls.filter(([q]) => q.includes('ask-owner'))).toEqual([
    [`is:issue is:open label:"ask-owner","ai-needs-detail","ai-awaiting-merge" repo:${repos[4]}`, 100],
  ]);
  expect(result.needsYou[0].class).toBe('recovering');
  expect(result.needsYou[0].reason.failure).toEqual({ reason_code: 'base_ci_red', action_code: 'fix_ticket', retry_safe: false });
});

const transient = { schema: 1, outcome: 'blocked', reason_code: 'github_transient', action_code: 'fix_ticket', retry_safe: true };
const failed = (failure: object) => `<!-- orbi:run=84360d31 -->\n<!-- orbi:comment=failure -->\n<!-- orbi:failure:v1 ${JSON.stringify(failure)} -->`;
const comment = (body: string) => http([{ body, id: 1, updated_at: item(1).updated_at, user: { login: 'publisher-canary' } }]);

it('reads the reports of all 21 blocked issues, newest first and at most two at a time', async () => {
  const f = await setup();
  f.needs.splice(0, f.needs.length, ...Array.from({ length: 21 }, (_, i) => item(i + 1)));
  let active = 0, peak = 0;
  f.reads.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    // Uneven reads finish out of order.
    await new Promise(resolve => setTimeout(resolve, f.reads.mock.calls.length % 2 ? 4 : 1));
    active--; return comment(failed(transient));
  });
  const result = await f.read();
  expect(result.needsYou.map(r => r.number)).toEqual(Array.from({ length: 21 }, (_, i) => 21 - i));
  expect(result.needsYou.every(r => r.reason.failure?.reason_code === 'github_transient' && r.retryable)).toBe(true);
  expect(result.sections.needsYou).toMatchObject({ state: 'available', problems: [] });
  expect(result.repos.find(r => r.repo === repos[4])?.needsYou).toBe(21);
  expect(peak).toBe(2);
  f.reads.mockClear(); await f.read(true); expect(f.reads).not.toHaveBeenCalled();
});

it('offers a retry only for a safe failure that nothing else holds', async () => {
  const f = await setup();
  const labels = (...names: string[]) => names.map(name => ({ name }));
  const cases = [
    { labels: labels('ai-blocked'), body: failed(transient), retryable: true },
    ...['ai-pr-opened', 'ai-fix-needed', 'ai-awaiting-merge'].map(name => ({ labels: labels('ai-blocked', name), body: failed(transient), retryable: false })),
    { labels: labels('ai-needs-detail'), body: failed(transient), retryable: false },
    { labels: labels('ai-blocked'), body: `${failed(transient)}\n${f.comments[0].split('\n').at(-1)}`, retryable: false },
    { labels: labels('ai-blocked'), body: failed({ ...transient, retry_safe: false }), retryable: false },
    { labels: labels('ai-blocked'), body: null, retryable: false },
  ];
  f.needs.splice(0, f.needs.length, ...cases.map((c, i) => ({ ...item(i + 1), labels: c.labels })));
  f.reads.mockImplementation(async (_, op) => {
    const { body } = cases[(op as { issue: number }).issue - 1];
    return body === null ? http({}, 500) : comment(body);
  });
  const rows = (await f.read()).needsYou;
  expect(rows).toHaveLength(cases.length);
  expect(rows.find(r => r.number === 6)?.reason.question?.id).toBe('q1');
  expect(rows.map(r => [r.number, r.retryable])).toEqual(cases.map((c, i) => [i + 1, c.retryable]).reverse());
});
