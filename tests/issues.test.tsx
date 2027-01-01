import { discover, discoveryHost } from './helpers/discovery';
import { describe, expect, it } from 'vitest';
import { classifyIssue } from '../shared/issues';
import { selectReports } from '../server/reports';

describe('Issues', () => {
  it('blocked_over_ready_and_closed_not_merged', () => {
    expect(classifyIssue('open', ['ai-ready', 'ai-blocked']).state).toBe('Blocked');
    expect(classifyIssue('closed', ['ai-ready']).state).toBe('Closed');
    expect(classifyIssue('closed', ['ai-merged']).provenance).toBe('reported');
  });
  it('newest_run_without_progress', () => {
    const comments = [
      { id: 1, updated_at: '2026-01-01T00:00:00Z', user: { login: 'runner' }, body: '<!-- orbi:run=11111111 -->\n<!-- orbi:progress:v1 {"step":"implement","reported_at":"2026-01-01T00:00:00Z","activity":null} -->' },
      { id: 2, updated_at: '2026-01-02T00:00:00Z', user: { login: 'runner' }, body: '<!-- orbi:run=22222222 -->\n<!-- orbi:comment=started -->' },
    ];
    const result = selectReports('owner/repo', 4, comments, ['runner'], true);
    expect(result.selectedRunId).toBe('22222222');
    expect(result.attribution).toEqual({ repo: 'owner/repo', issue: 4, commentId: 2, updatedAt: '2026-01-02T00:00:00Z' });
    expect(result.progress.status).toBe('missing');
  });
});

import { afterEach, vi } from 'vitest';
import { readFile, mkdir, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { ReportSelection, IssueDetail, IssuePage, issuesList, issuesSearch, issuesGet, issuesAnswer, issuesCreate, issuesRelabel, issuesExplain, issueStates, neutralLabelColor, labelForeground, labelLuminance } from '../shared/issues';
import { GitHubReader } from '../server/github';
import { BlockersReader } from '../server/blockers';
import { ReadPorts, type ProcessOperation } from '../server/read-ports';
import { ConfigRepository } from '../server/config';
import { fixture } from './helpers/fixtures';
import contribute from '../index.server';
import { homeOverview } from '../shared/overview';
import { attentionList } from '../shared/attention';
import { deploymentsList } from '../shared/common';
import { deploymentsConfig, fleetRead } from '../shared/fleet';
import { runsList, runsRead } from '../shared/runs';
import { blockersList, blockersRead, waitGuidance } from '../shared/blockers';
import { githubAccount } from '../shared/github-account';
import { servicesBoard, servicesWork } from '../shared/board';
import { servicesInventory } from '../shared/services';
import { deploymentsMilestones, deploymentsCandidates, deploymentsAct, issuesCommand, jobsList, issuesSuggest, issuesSuggestions } from '../shared/jobs';
import { sessionsList, sessionsStart } from '../shared/sessions';
import { workspaceShortcutStatus } from '../shared/workspace-shortcut';
import type { PluginServerContext } from '@getpaseo/plugin/server';
const reports = JSON.parse(await readFile(new URL('./fixtures/github/reports.json', import.meta.url), 'utf8'));
const rest = JSON.parse(await readFile(new URL('./fixtures/github/rest.json', import.meta.url), 'utf8'));
const repo = 'Example/project', run = reports.run;
const marker = (id = run) => `<!-- orbi:run=${id} -->`;
const block = (name: string, data: unknown, version = 1) => `<!-- orbi:${name}:v${version} ${JSON.stringify(data)} -->`;
const kind = (value: string) => `<!-- orbi:comment=${value} -->`;
function comment(id: number, body: string, login = 'runner', updated_at = `2026-10-15T06:20:${String(id).padStart(2, '0')}Z`) { return { id, body, user: { login }, updated_at, author_association: 'OWNER' }; }
const select = (comments: unknown[], complete = true) => ReportSelection.parse(selectReports(repo, 4, comments, ['runner'], complete));
const response = (data: unknown, status = 200, headers: Record<string, string> = {}) => `HTTP/2.0 ${status} Status\r\nContent-Type: application/json\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n${JSON.stringify(data)}`;
const cleanups: (() => unknown)[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllEnvs(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function fakeReader() {
  let now = Date.parse('2026-10-15T06:20:00Z');
  const process = vi.fn<ReadPorts['process']>().mockResolvedValue(response([]));
  const resolve = vi.fn((id: string) => { if (id !== 'demo') throw new Error('deployment_unavailable'); return { repo, trustedPublisherLogins: ['runner'] } as unknown as ReturnType<ConfigRepository['resolve']>; });
  const reader = new GitHubReader({ resolve }, { process, clock: () => new Date(now) });
  return { reader, process, advance: (ms = 30001) => { now += ms; }, now: () => now };
}

describe('lifecycle_and_pagination', () => {
  it('scopes title search, strips qualifiers, bounds text and maps deployment roles on both reads', async () => {
    const repo = 'XelHaku/arenaton';
    const item = { ...rest.issue, repository_url: `https://api.github.com/repos/${repo}`, labels: [{ name: 'working' }, { name: 'design' }] };
    const search = vi.fn().mockResolvedValue(response({ total_count: 3, incomplete_results: false,
      items: [item, { ...item, repository_url: `${item.repository_url}2` }, { ...item, pull_request: {} }] }));
    const resolve = () => ({ repo, labels: { in_progress: 'working' } } as unknown as ReturnType<ConfigRepository['resolve']>);
    const reader = new GitHubReader({ resolve }, { search, clock: () => new Date(), process: async () => response([item]) });
    const result = issuesSearch.output.parse(await reader.searchIssues('demo', 'hero'));
    expect(search).toHaveBeenCalledWith(`repo:${repo} is:issue in:title "hero"`, 20);
    expect(result.data?.records).toHaveLength(1);
    expect(result.data?.records).toEqual((await reader.listIssues('demo', 1)).data?.records);
    expect(result.data?.records[0]).toMatchObject({ state: 'Implementing', labelDetails: [{ name: 'working', role: 'in_progress' }, { name: 'design' }] });
    await reader.searchIssues('demo', 'hero "repo:other/x"');
    expect(search).toHaveBeenLastCalledWith(`repo:${repo} is:issue in:title "hero repoother/x"`, 20);
    await reader.searchIssues('demo', 'x'.repeat(110));
    expect(search).toHaveBeenLastCalledWith(`repo:${repo} is:issue in:title "${'x'.repeat(100)}"`, 20);
  });
  it('covers every lifecycle combination and authoritative closed/merged facts', () => {
    const labels = ['ai-merged', 'ai-blocked', 'ai-needs-detail', 'ai-epic', 'ai-awaiting-merge', 'ai-pr-opened', 'ai-fix-needed', 'ai-in-progress', 'ai-planning', 'ai-paused', 'ai-ready'];
    const states = ['Merged', 'Blocked', 'Needs detail', 'Coordination', 'Reviewing', 'Reviewing', 'Reviewing', 'Implementing', 'Planning', 'Paused', 'Ready candidate'];
    for (let bits = 0; bits < 2 ** labels.length; bits++) {
      const present = labels.filter((_, i) => bits & 2 ** i);
      const first = labels.findIndex(label => present.includes(label));
      const expected = first < 0 ? 'Other' : states[first];
      expect(classifyIssue('open', present).state).toBe(expected);
      expect(classifyIssue('closed', present).state).toBe(present.includes('ai-merged') ? 'Merged' : 'Closed');
      expect(classifyIssue('open', present, true)).toMatchObject({ state: 'Merged', provenance: 'verified' });
      expect(classifyIssue('open', present).warning).toBe(present.length > 1);
    }
    expect(classifyIssue('open', ['ai-human-review']).state).toBe('Other');
  });
  it('browses server-side open/closed/all state by default, excludes PRs and never treats errors as empty/ready', async () => {
    const f = fakeReader();
    f.process.mockResolvedValueOnce(response([rest.issue, { ...rest.issue, number: 9, pull_request: { url: 'https://example.invalid' } }]));
    const first = await f.reader.listIssues('demo', 1);
    expect(first.state).toBe('available');
    expect(IssuePage.parse(first.data).records.map(r => r.number)).toEqual([4]);
    expect(first.data?.records[0]).toMatchObject({ state: 'Blocked', warning: true, provenance: 'github' });
    expect(first.data?.dependencyStatus).toBe('unknown');
    // Open is the browse default and an explicit server-side state, never all.
    expect(first.data).toMatchObject({ state: 'open', label: null });
    expect(f.process.mock.calls[0][1]).toEqual({ kind: 'gh-api-get', resource: 'issues', state: 'open', order: 'updated_desc', page: 1 });
    for (const state of ['closed', 'all'] as const) {
      f.advance(); f.process.mockResolvedValueOnce(response([rest.issue]));
      expect((await f.reader.listIssues('demo', 1, state)).data).toMatchObject({ state, label: null });
      expect(f.process.mock.calls.at(-1)?.[1]).toEqual({ kind: 'gh-api-get', resource: 'issues', state, order: 'updated_desc', page: 1 });
    }
    f.advance(); f.process.mockResolvedValueOnce(response({}, 401));
    const stale = await f.reader.listIssues('demo', 1);
    expect(stale).toMatchObject({ state: 'stale', data: first.data, lastSuccessfulAt: first.lastSuccessfulAt, problems: [{ code: 'auth_denied' }] });
    const unavailable = await f.reader.listIssues('demo', 2);
    expect(unavailable).toMatchObject({ state: 'available', data: { records: [] } }); // separate observed page, not stale page 1
    const denied = fakeReader(); denied.process.mockResolvedValue(response({}, 401));
    expect(await denied.reader.listIssues('demo', 1)).toMatchObject({ state: 'unavailable', data: null, problems: [{ code: 'auth_denied' }] });
    expect(JSON.stringify(first)).not.toContain('BODY_CANARY');
  });
  it('keeps a continuation action for a page that contains only pull requests', async () => {
    const f = fakeReader();
    f.process.mockResolvedValue(response(Array.from({ length: 100 }, (_, index) => ({ ...rest.issue, number: index + 1, pull_request: { url: 'https://example.invalid' } }))));
    const heavy = await f.reader.listIssues('demo', 1, 'open');
    expect(heavy).toMatchObject({ state: 'available', data: { state: 'open', hasNextPage: true, records: [] } });
    expect(heavy.data?.records).toEqual([]);
  });
  it('validates label colors, falls back to a neutral chip and keeps lifecycle/provenance unchanged', async () => {
    const raw = { ...rest.issue, labels: [
      { name: 'ai-ready', color: '00FF00' },
      { name: 'ai-blocked' },
      { name: 'needs triage', color: 'not-a-color' },
      { name: 'odd', color: '00FF0' },
      { name: 'hashy', color: '#00ff00' },
    ] };
    const f = fakeReader(); f.process.mockResolvedValue(response([raw]));
    const page = await f.reader.listIssues('demo', 1);
    const record = IssuePage.parse(page.data).records[0];
    // Literal names stay classification evidence; colors are presentation only.
    expect(record.labels).toEqual(['ai-ready', 'ai-blocked', 'needs triage', 'odd', 'hashy']);
    expect(record.labelDetails).toEqual([
      { name: 'ai-ready', color: '#00ff00' },
      { name: 'ai-blocked', color: neutralLabelColor },
      { name: 'needs triage', color: neutralLabelColor },
      { name: 'odd', color: neutralLabelColor },
      { name: 'hashy', color: neutralLabelColor },
    ]);
    expect(record).toMatchObject({ state: 'Blocked', badge: 'ai-blocked', provenance: 'github', warning: true });
    // The chip ink is chosen at the black/white luminance crossover, so every
    // accepted repository color clears WCAG AA 4.5:1 against its own fill.
    const contrast = (left: string, right: string) => {
      const [high, low] = [labelLuminance(left), labelLuminance(right)].sort((a, b) => b - a);
      return (high + 0.05) / (low + 0.05);
    };
    for (const color of ['#00ff00', '#00FF00', '#0d1117', neutralLabelColor, 'not-a-color', '#808080', '#767676', '#aaaaaa', '#ffff00', '#0000ff']) {
      const ink = labelForeground(color);
      expect(ink).toBe(labelLuminance(color) > 0.179 ? '#000000' : '#ffffff');
      expect(contrast(ink, /^#[0-9a-fA-F]{6}$/.test(color) ? color : neutralLabelColor)).toBeGreaterThanOrEqual(4.5);
    }
    // Presentation metadata is validated at the contract boundary too.
    expect(() => IssuePage.parse({ ...page.data, records: [{ ...record, labelDetails: [{ name: 'x', color: 'red' }] }] })).toThrow();
    expect(IssuePage.parse({ ...page.data, records: [{ ...record, labelDetails: [{ name: 'x', color: '#00ff00' }] }] }).records[0].labelDetails).toEqual([{ name: 'x', color: '#00ff00' }]);
  });
  it('isolates cached issue details and reports when discovery reuses a family', async () => {
    let currentRepo = repo;
    const process = vi.fn<ReadPorts['process']>().mockImplementation(async (_, op) =>
      response(op.kind === 'gh-api-get' && op.resource === 'issue' ? { ...rest.issue, number: 4 } : []));
    const reader = new GitHubReader({ resolve: () => ({ repo: currentRepo, trustedPublisherLogins: ['runner'] } as unknown as ReturnType<ConfigRepository['resolve']>) },
      { process, clock: () => new Date() });
    for (currentRepo of [repo, 'Other/project']) {
      expect((await reader.getIssue('demo', 4)).data?.issue.url).toBe(`https://github.com/${currentRepo}/issues/4`);
    }
    expect(process).toHaveBeenCalledTimes(6);
  });
  it('encodes one exact label server-side and isolates observations per repository, state, label and page', async () => {
    let now = Date.parse('2026-10-15T06:20:00Z'), issued = 0;
    let currentRepo = repo;
    const process = vi.fn<ReadPorts['process']>().mockImplementation(async () => { issued += 1; return response([{ ...rest.issue, number: issued }]); });
    const reader = new GitHubReader({ resolve: () => ({ repo: currentRepo, trustedPublisherLogins: ['runner'] } as unknown as ReturnType<ConfigRepository['resolve']>) },
      { process, clock: () => new Date(now) });
    const first = await reader.listIssues('demo', 1, 'open', 'good first issue');
    expect(first.data).toMatchObject({ state: 'open', label: 'good first issue', records: [{ number: 1 }] });
    expect(process.mock.calls[0][1]).toEqual({ kind: 'gh-api-get', resource: 'issues', state: 'open', label: 'good first issue', order: 'updated_desc', page: 1 });
    // Same identity is a cache hit; a different state, label, page or repository is not.
    expect((await reader.listIssues('demo', 1, 'open', 'good first issue')).data?.records[0].number).toBe(1);
    expect(process).toHaveBeenCalledTimes(1);
    expect((await reader.listIssues('demo', 1, 'closed', 'good first issue')).data?.records[0].number).toBe(2);
    expect((await reader.listIssues('demo', 1, 'open', 'ai-ready')).data?.records[0].number).toBe(3);
    expect((await reader.listIssues('demo', 1, 'open')).data?.records[0].number).toBe(4);
    expect((await reader.listIssues('demo', 2, 'open', 'good first issue')).data?.records[0].number).toBe(5);
    currentRepo = 'Other/project';
    expect(await reader.listIssues('demo', 1, 'open', 'good first issue')).toMatchObject({
      data: { repo: 'Other/project', records: [{ number: 6, url: 'https://github.com/Other/project/issues/6' }] } });
    expect(process).toHaveBeenCalledTimes(6);
    currentRepo = repo;
    expect((await reader.listIssues('demo', 1, 'open', 'good first issue')).data?.records[0].number).toBe(1);
    expect(process).toHaveBeenCalledTimes(6);
    // Bounds: an unsupported state or an inexact label never reaches the process port.
    for (const [state, label] of [['merged', null], ['open', 'bad,label'], ['open', 'ai-ready\n'], ['open', 'x'.repeat(101)], ['open', ' leading']] as const) {
      await expect(reader.listIssues('demo', 1, state as never, label)).rejects.toThrow('unsafe_path');
    }
    expect(process).toHaveBeenCalledTimes(6);
    expect(() => issuesList.input.parse({ deploymentId: 'demo', page: 1, state: 'merged' })).toThrow();
    expect(() => issuesList.input.parse({ deploymentId: 'demo', page: 1, label: 'bad,label' })).toThrow();
    now += 1; await reader.listIssues('demo', 10, 'all', 'good first issue');
    expect(process.mock.calls.at(-1)?.[1]).toEqual({ kind: 'gh-api-get', resource: 'issues', state: 'all', label: 'good first issue', order: 'updated_desc', page: 10 });
    // A literal non-ASCII label is accepted as written; encoding is the port's job.
    now += 1; await reader.listIssues('demo', 2, 'closed', 'bug ünïcode');
    expect(process.mock.calls.at(-1)?.[1]).toEqual({ kind: 'gh-api-get', resource: 'issues', state: 'closed', label: 'bug ünïcode', order: 'updated_desc', page: 2 });
    await expect(reader.listIssues('demo', 11, 'open')).rejects.toThrow('unsafe_path');
  });
  it('collects complete open membership across pages; capped/failed initial reads establish nothing', async () => {
    const f = fakeReader();
    const page = Array.from({ length: 100 }, (_, i) => ({ ...rest.issue, number: i + 1 }));
    f.process.mockResolvedValueOnce(response(page)).mockResolvedValueOnce(response([{ ...rest.issue, number: 101 }]));
    const good = await f.reader.listIssueScope('demo');
    expect(good.complete).toBe(true); expect(good.records).toHaveLength(101);
    // The scope scans creation order ascending, so updates cannot move an issue across pages.
    expect(f.process.mock.calls.map(([, op]) => op)).toEqual([1, 2].map(page => ({ kind: 'gh-api-get', resource: 'issues', state: 'open', order: 'created_asc', page })));
    // Ten full pages of distinct issues hit the page cap rather than a duplicate.
    const distinct = (page: number) => Array.from({ length: 100 }, (_, i) => ({ ...rest.issue, number: (page - 1) * 100 + i + 1 }));
    f.advance(); f.process.mockImplementation(async (_id, op) => response(distinct(op.kind === 'gh-api-get' ? op.page : 1)));
    const capped = await f.reader.listIssueScope('demo');
    expect(capped).toMatchObject({ complete: false, records: good.records, observedAt: good.observedAt, problems: [{ code: 'incomplete' }] });
    expect(f.process).toHaveBeenCalledTimes(12);
    const initial = fakeReader(); initial.process.mockImplementation(async (_id, op) => response(distinct(op.kind === 'gh-api-get' ? op.page : 1)));
    expect(await initial.reader.listIssueScope('demo')).toMatchObject({ complete: false, records: [] });
    const failure = fakeReader(); failure.process.mockResolvedValueOnce(response(page)).mockRejectedValueOnce(new Error('NETWORK_SECRET'));
    expect(await failure.reader.listIssueScope('demo')).toMatchObject({ complete: false, records: [], problems: [{ code: 'network_failed' }] });
  });
  it('reports a scope scan that repeats an issue number as incomplete and never returns duplicates', async () => {
    const f = fakeReader();
    const page = Array.from({ length: 100 }, (_, i) => ({ ...rest.issue, number: i + 1 }));
    f.process.mockResolvedValueOnce(response(page)).mockResolvedValueOnce(response([]));
    const good = await f.reader.listIssueScope('demo');
    expect(good).toMatchObject({ complete: true });
    expect(good.records.map(record => record.number)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    // A page 2 that repeats the last page-1 number is the observable symptom of a
    // live order shift: the scan is not complete membership, even though every
    // page is full and the read succeeded.
    f.advance(); f.process.mockResolvedValue(response(page.slice(1).concat({ ...rest.issue, number: 100 })));
    const repeated = await f.reader.listIssueScope('demo');
    expect(repeated).toMatchObject({ complete: false, records: good.records, observedAt: good.observedAt, problems: [{ source: 'github', code: 'incomplete' }] });
    expect(repeated.records).toEqual(good.records);
    const numbers = repeated.records.map(record => record.number);
    expect(new Set(numbers).size).toBe(numbers.length);
    // Without a previous complete scope the same duplicate establishes no membership.
    const initial = fakeReader();
    initial.process.mockResolvedValueOnce(response(page)).mockResolvedValueOnce(response(page.slice(1).concat({ ...rest.issue, number: 100 })));
    expect(await initial.reader.listIssueScope('demo')).toMatchObject({ complete: false, records: [], problems: [{ code: 'incomplete' }] });
    // User outcome: Blockers reports unavailable membership (its "not an empty
    // success" copy) instead of claiming a complete scope with no blockers.
    const scoped = fakeReader();
    const many = page.map(record => ({ ...record, labels: record.number === 1 ? [{ name: 'ai-blocked' }] : [{ name: 'ai-ready' }] }));
    scoped.process.mockResolvedValueOnce(response(many)).mockResolvedValueOnce(response([]));
    expect(await scoped.reader.listIssueScope('demo')).toMatchObject({ complete: true });
    scoped.advance();
    scoped.process.mockImplementation(async (_id, op) => {
      if (op.kind !== 'gh-api-get') throw new Error('unexpected operation');
      if (op.resource === 'comments') return response([]);
      return response(op.page === 1 ? many : many.slice(1).concat({ ...many[0], number: 100, labels: [{ name: 'ai-ready' }] }));
    });
    const blockers = new BlockersReader({ resolve: () => ({ repo, trustedPublisherLogins: ['runner'] }) as unknown as ReturnType<ConfigRepository['resolve']> }, scoped.reader,
      { clock: () => new Date(scoped.now()), statArtifact: vi.fn() } as unknown as Pick<ReadPorts, 'clock' | 'statArtifact'>);
    const observed = await blockers.list({ deploymentId: 'demo', page: 1 });
    expect(observed.data).toMatchObject({ complete: false, records: [{ issue: { number: 1 } }] });
    expect(observed.problems).toContainEqual({ source: 'github', code: 'incomplete' });
  });
});

describe('trusted_report_selection', () => {
  it('accepts pinned progress, failure, scene and base CI contracts with attribution and suppressed targets', () => {
    const result = select([
      comment(1, `${marker()}\n${block('progress', reports.progress)}\n\nPROSE_CANARY`),
      comment(2, `${marker()}\n${kind('failure')}\n${block('failure', reports.failure)}\n${block('base-ci-red', reports.baseCi)}`),
      comment(3, `${marker()}\n${kind('review-round')}\n${block('scene', reports.scene)}`),
    ]);
    expect(result).toMatchObject({ selectedRunId: run, complete: true, progress: { status: 'available', data: { step: 'review', activity: { target: null } }, attribution: { repo, issue: 4, commentId: 1 } }, failure: { status: 'available', data: { action_code: 'fix_ticket' } }, baseCi: { status: 'available', data: { state: 'waiting' } }, prIdentity: { status: 'available', number: 42, source: 'scene' } });
    expect(JSON.stringify(result)).not.toMatch(/TARGET_CANARY|PROSE_CANARY|body|author_association/);
  });
  it('uses trusted requeues for run attribution only', () => {
    const old = comment(1, `${marker()}\n${block('progress', reports.progress)}`);
    const next = '22222222';
    const body = `${marker(next)}\n${kind('requeued')}\nRequeued for another attempt.`;
    expect(select([old, comment(2, body)])).toMatchObject({ selectedRunId: next, attribution: { commentId: 2 }, progress: { status: 'missing' } });
    expect(select([old, comment(2, body, 'attacker')]).selectedRunId).toBe(run);
    const fakeScene = block('scene', { ...reports.scene, run_id: next });
    expect(select([comment(2, `${marker(next)}\n${kind('requeued')}\n${fakeScene}`)]).prIdentity.status).toBe('missing');
  });
  it.each(['release_failed', 'no_commit_delivered', 'no_file_change', 'provider_balance', 'attachment_unavailable', 'base_branch_changed', 'pr_body_fixes_missing'])('accepts formal failure reason %s', reason_code => {
    const data = { ...reports.failure, reason_code, action_code: 'fix_ticket', retry_safe: false };
    expect(select([comment(1, `${marker()}\n${kind('failure')}\n${block('failure', data)}`)]).failure).toMatchObject({ status: 'available', data });
  });
  it('reads base CI before the exact final fix-issues receipt, not as PR identity', () => {
    const prefix = `${marker()}\n${kind('failure')}\n${block('failure', reports.failure)}\n\nReadable diagnostics\n\n`;
    const base = block('base-ci-red', reports.baseCi);
    const receipt = '<!-- orbi-base-ci-red-fix-issues scene=0123456789abcdef -->';
    const tail = `${base}\n\n${receipt}`;
    expect(select([comment(1, prefix + tail)])).toMatchObject({ baseCi: { status: 'available', attribution: { commentId: 1 } }, scene: { status: 'missing' }, prIdentity: { status: 'missing' } });
    for (const invalid of [tail + '\nmore prose', tail.replace('0123', 'XYZ'), `${base}\n\n> ${receipt}`, `> ${tail}`, `\`\`\`\n${base}\n\`\`\`\n\n${receipt}`, `${base}\n\nadditional prose\n\n${receipt}`]) {
      expect(select([comment(1, prefix + invalid)]).baseCi.status).toBe('missing');
    }
    expect(select([comment(1, prefix.replace('base_ci_red', 'tests_failed') + tail)]).baseCi.status).toBe('missing');
    expect(select([comment(1, prefix + base + '\n\n' + tail)]).baseCi.status).toBe('invalid');
  });
  it('reads the pinned base-CI writer final block only on a formal base_ci_red failure', () => {
    const body = `${marker()}\n${kind('failure')}\n${block('failure', reports.failure)}\n\nReadable failure and repair prose\n\n${block('base-ci-red', reports.baseCi)}`;
    expect(select([comment(1, body)]).baseCi.status).toBe('available');
    expect(select([comment(1, body.replace('\n\n' + block('base-ci-red', reports.baseCi), '\n\n> ' + block('base-ci-red', reports.baseCi)))]).baseCi.status).toBe('missing');
  });
  it('rejects untrusted, quoted, fenced, malformed prefix and unknown kind without authorAssociation authentication', () => {
    const good = comment(1, `${marker()}\n${block('progress', reports.progress)}`);
    for (const body of [
      `> ${marker('22222222')}\n${block('progress', reports.progress)}`,
      `\`\`\`html\n${marker('22222222')}\n${block('progress', reports.progress)}\n\`\`\``,
      `prose\n${marker('22222222')}`, `${marker('22222222')}\n${kind('invented')}`,
      `${marker('bad-run')}\n${kind('started')}`,
    ]) expect(select([good, comment(2, body)]).selectedRunId).toBe(run);
    expect(select([good, comment(2, `${marker('22222222')}\n${kind('started')}`, 'attacker')]).selectedRunId).toBe(run);
    expect(select([comment(2, `${marker()}\n\n${block('progress', reports.progress)}`)]).progress.status).toBe('missing');
    expect(select([comment(2, 'Orbi progress: PROSE_CANARY')]).selectedRunId).toBeNull();
  });
  it('selects by updated time then numeric comment id, keeps same-run progress, and never falls back across runs', () => {
    const old = comment(1, `${marker()}\n${block('progress', reports.progress)}`);
    const newer = comment(2, `${marker('22222222')}\n${kind('started')}`);
    expect(select([old, newer]).progress.status).toBe('missing');
    expect(select([old, comment(2, `${marker()}\n${kind('started')}`)]).progress.status).toBe('available');
    const late = { ...old, updated_at: '2026-10-15T07:00:00Z' };
    expect(select([late, newer]).selectedRunId).toBe(run);
    expect(select([old, { ...newer, updated_at: old.updated_at }]).selectedRunId).toBe('22222222');
    for (const token of [block('progress', reports.progress, 9), '<!-- orbi:progress:v1 {"step": -->', block('progress', { ...reports.progress, step: 'made_up' })]) {
      const result = select([old, comment(2, `${marker('22222222')}\n${token}`)]);
      expect(result.selectedRunId).toBe('22222222');
      expect(result.progress.status).toBe(token.includes(':v9') ? 'unsupported' : 'invalid');
    }
    expect(select([old], false)).toMatchObject({ complete: false, selectedRunId: null, progress: { status: 'missing' } });
  });
  it('rejects duplicate blocks, unknown fields and enum/schema drift', () => {
    const progress = block('progress', reports.progress);
    expect(select([comment(1, `${marker()}\n${progress}\n${progress}`)]).progress.status).toBe('invalid');
    for (const data of [{ ...reports.failure, reason_code: 'arbitrary' }, { ...reports.failure, action_code: 'execute' }, { ...reports.failure, outcome: 'ready' }, { ...reports.failure, schema: 2 }, { ...reports.failure, retry_safe: 'true' }, { ...reports.failure, prose: 'SECRET' }]) {
      expect(select([comment(1, `${marker()}\n${kind('failure')}\n${block('failure', data)}`)]).failure.status).toBe('invalid');
    }
    for (const data of [{ ...reports.progress, activity: { ...reports.progress.activity, kind: 'tool' } }, { ...reports.progress, reported_at: null }, { ...reports.progress, activity: {} }]) expect(select([comment(1, `${marker()}\n${block('progress', data)}`)]).progress.status).toBe('invalid');
    for (const data of [{ ...reports.baseCi, state: 'green' }, { ...reports.baseCi, schema: 2 }]) expect(select([comment(1, `${marker()}\n${kind('failure')}\n${block('base-ci-red', data)}`)]).baseCi.status).toBe('invalid');
    for (const data of [{ ...reports.scene, external: false }, { ...reports.scene, review_round: -1 }, { ...reports.scene, run_id: '22222222' }, { ...reports.scene, pr_url: 'https://github.com/Foreign/project/pull/42' }, { ...reports.scene, pr_url: 'https://github.com/Example/project/pull/0' }]) expect(select([comment(1, `${marker()}\n${block('scene', data)}`)]).scene.status).toBe('invalid');
  });
  it('does not reinterpret kinded or non-leading progress as a formal progress comment', () => {
    expect(select([comment(1, `${marker()}\n${kind('started')}\n${block('progress', reports.progress)}`)]).progress.status).toBe('missing');
    expect(select([comment(1, `${marker()}\n${block('scene', reports.scene)}\n${block('progress', reports.progress)}`)]).progress.status).toBe('missing');
  });
  it('does not hide a newest failure missing its own record behind an older same-run failure', () => {
    const older = comment(1, `${marker()}\n${kind('failure')}\n${block('failure', reports.failure)}`);
    const newest = comment(2, `${marker()}\n${kind('failure')}\n\nLegacy prose only`);
    expect(select([older, newest]).failure.status).toBe('missing');
  });
  it('supports receipt-only identity and exposes scene/receipt conflicts with no selected PR', () => {
    const receipt = comment(2, `${marker()}\n${kind('merged')}\nReadable PROSE_CANARY\n\n${reports.receipt}`);
    expect(select([receipt])).toMatchObject({ mergedReceipt: { status: 'available', data: { review_rounds: 2, commits: 3 } }, prIdentity: { status: 'available', source: 'receipt', number: 42 } });
    const scene = comment(1, `${marker()}\n${block('scene', { ...reports.scene, pr_url: `https://github.com/${repo}/pull/43` })}`);
    expect(select([scene, receipt]).prIdentity).toEqual({ status: 'conflict' });
    const same = comment(1, `${marker()}\n${block('scene', reports.scene)}`);
    expect(select([same, receipt]).prIdentity).toMatchObject({ status: 'available', source: 'scene' });
    for (const malformed of [
      reports.receipt.replace('- commits=3', '- commits=3\n- commits=3'),
      reports.receipt.replace('- commits=3', '- commits=3\n- commits=4'),
      `${reports.receipt}\n${reports.receipt}`,
      reports.receipt.replace('- commits=3', '- commits=-1'),
      reports.receipt.replace('merge_commit=' + 'b'.repeat(40), 'merge_commit=bad'),
      reports.receipt.replace('run_id=' + run, 'run_id=22222222'),
      reports.receipt.replace('https://github.com/Example/project/pull/42', 'https://github.com/Foreign/project/pull/42'),
      reports.receipt.split('\n').map((line: string) => `> ${line}`).join('\n'),
      `\`\`\`html\n${reports.receipt}\n\`\`\``,
    ]) {
      const result = select([same, comment(2, `${marker()}\n${kind('merged')}\n\n${malformed}`)]);
      expect(result.mergedReceipt.status).toBe('invalid'); expect(result.prIdentity).toEqual({ status: 'invalid' });
    }
  });
});

describe('github_boundary_and_backoff', () => {
  it('coalesces selected reports, paginates fully, retains complete run on partial refresh and never scans historical issue comments', async () => {
    const f = fakeReader();
    const records = Array.from({ length: 100 }, (_, i) => comment(i + 1, `${marker()}\n${kind('started')}`, 'runner', '2026-10-15T06:20:01Z'));
    f.process.mockResolvedValueOnce(response(records)).mockResolvedValueOnce(response([comment(101, `${marker()}\n${block('progress', reports.progress)}`, 'runner', '2026-10-15T06:21:00Z')]));
    const [a, b] = await Promise.all([f.reader.readIssueReports('demo', 4), f.reader.readIssueReports('demo', 4)]);
    expect(a).toEqual(b); expect(a.progress.status).toBe('available'); expect(f.process).toHaveBeenCalledTimes(2);
    expect(f.process.mock.calls.map(([, op]) => op)).toEqual([1, 2].map(page => ({ kind: 'gh-api-get', resource: 'comments', issue: 4, page })));
    f.advance(); f.process.mockResolvedValueOnce(response(records)).mockResolvedValueOnce(response({}, 500));
    expect(await f.reader.readIssueReports('demo', 4)).toMatchObject({ selectedRunId: run, complete: false, progress: a.progress });
    const initial = fakeReader(); initial.process.mockResolvedValue(response(records));
    expect(await initial.reader.readIssueReports('demo', 4)).toMatchObject({ complete: false, selectedRunId: null });
    const browse = fakeReader(); await browse.reader.listIssues('demo', 1); await browse.reader.listIssueScope('demo');
    expect(browse.process.mock.calls.every(([, op]) => op.kind === 'gh-api-get' && op.resource === 'issues')).toBe(true);
  });
  it('retries a permission 403 after 60 seconds despite an hourly quota reset', async () => {
    const f = fakeReader();
    f.process.mockResolvedValueOnce(response({}, 403, { 'X-RateLimit-Remaining': '4999', 'X-RateLimit-Reset': String(f.now() / 1000 + 3600) }));
    expect(await f.reader.listIssues('demo', 1)).toMatchObject({ state: 'unavailable', problems: [{ code: 'auth_denied' }] });
    f.advance(60001);
    expect(await f.reader.listIssues('demo', 1)).toMatchObject({ state: 'available' });
    expect(f.process).toHaveBeenCalledTimes(2);
  });
  it.each([[429, 'retry'], [429, 'reset'], [429, 'absent'], [403, 'retry'], [403, 'reset']] as const)('honors %i %s rate gate, including manual refresh and other deployments/selectors', async (status, mode) => {
    const f = fakeReader();
    const headers: Record<string, string> = mode === 'retry' ? { 'Retry-After': '90' } : mode === 'reset' ? { 'X-RateLimit-Reset': String(f.now() / 1000 + 90) } : {};
    if (status === 403 && mode === 'reset') headers['X-RateLimit-Remaining'] = '0';
    f.process.mockResolvedValueOnce(response({}, status, headers));
    expect(await f.reader.listIssues('demo', 1)).toMatchObject({ state: 'unavailable', problems: [{ code: 'rate_limited' }] });
    f.advance(30001);
    expect(await f.reader.listIssues('demo', 1)).toMatchObject({ state: 'unavailable', problems: [{ code: 'rate_limited' }] });
    expect(await f.reader.listIssueScope('demo')).toMatchObject({ complete: false, problems: [{ code: 'rate_limited' }] });
    expect(f.process).toHaveBeenCalledTimes(1);
    f.advance(30001);
    if (mode !== 'absent') {
      expect(await f.reader.listIssues('demo', 1)).toMatchObject({ problems: [{ code: 'rate_limited' }] });
      expect(f.process).toHaveBeenCalledTimes(1);
      f.advance(30000);
    }
    expect(await f.reader.listIssues('demo', 2)).toMatchObject({ state: 'available' });
    expect(f.process).toHaveBeenCalledTimes(2);
  });
  it('treats 403 without quota exhaustion as auth denial and applies fallback backoff; missing dependencies are not unblocked', async () => {
    const f = fakeReader(); f.process.mockResolvedValueOnce(response({}, 403, { 'X-RateLimit-Remaining': '3000' }));
    expect(await f.reader.readDependencies('demo', 4)).toMatchObject({ complete: false, records: [], problems: [{ code: 'auth_denied' }] });
    await f.reader.listIssues('demo', 1); expect(f.process).toHaveBeenCalledTimes(1);
    f.advance(60001); f.process.mockResolvedValueOnce(response({}, 404));
    expect(await f.reader.readDependencies('demo', 4)).toMatchObject({ complete: false, records: [], problems: [{ code: 'not_found' }] });
  });
  it('never attributes a foreign native dependency to the selected repository', async () => {
    const f = fakeReader();
    f.process.mockResolvedValue(response([{ ...rest.issue, html_url: 'https://github.com/Foreign/project/issues/4' }]));
    expect(await f.reader.readDependencies('demo', 4)).toMatchObject({ complete: false, records: [], problems: [{ code: 'invalid_response' }] });
  });
  it('reduces the final child deadline to the remaining 60-second collection budget', async () => {
    const f = fakeReader();
    f.process.mockImplementation(async (_id, op) => { f.advance(9800); return response(Array.from({ length: 100 }, (_, i) => ({ ...rest.issue, number: (op.kind === 'gh-api-get' ? op.page - 1 : 0) * 100 + i + 1 }))); });
    expect(await f.reader.listIssueScope('demo')).toMatchObject({ complete: false, problems: [{ code: 'deadline' }] });
    expect(f.process.mock.calls[6][2]).toBe(1200);
  });
  it('enforces cycle deadline, exact PR identity and head-only safe check projection', async () => {
    const f = fakeReader();
    f.process.mockImplementationOnce(async () => { f.advance(60001); return response(Array.from({ length: 100 }, () => rest.issue)); });
    expect(await f.reader.listIssueScope('demo')).toMatchObject({ complete: false, records: [], problems: [{ code: 'deadline' }] });
    f.process.mockResolvedValueOnce(response(rest.pull)).mockResolvedValueOnce(response(rest.checks));
    const pr = await f.reader.getPullRequestEvidence('demo', 42);
    expect(pr).toMatchObject({ number: 42, mergedAt: rest.pull.merged_at, head: 'a'.repeat(40), checks: { complete: true } });
    expect(JSON.stringify(pr)).not.toContain('OUTPUT_CANARY');
    expect(f.process.mock.calls.at(-1)?.[1]).toEqual({ kind: 'gh-api-get', resource: 'checks', sha: 'a'.repeat(40), page: 1 });
    f.process.mockResolvedValueOnce(response({ ...rest.pull, number: 43, html_url: 'https://github.com/Foreign/repo/pull/43' }));
    await expect(f.reader.getPullRequestEvidence('demo', 43)).rejects.toThrow('invalid_response');
    await expect(f.reader.listIssues('unauthorized', 1)).rejects.toThrow('deployment_unavailable');
  });
  it('uses terminal GitHub facts over progress and verifies merges only through exact-repo PR merged_at', async () => {
    const f = fakeReader();
    f.process.mockImplementation(async (_id, op) => {
      if (op.kind !== 'gh-api-get') throw new Error('unexpected');
      if (op.resource === 'issue') return response({ ...rest.issue, state: 'closed', labels: [] });
      if (op.resource === 'comments') return response([comment(1, `${marker()}\n${block('progress', reports.progress)}`), comment(2, `${marker()}\n${kind('merged')}\n\n${reports.receipt}`)]);
      if (op.resource === 'pull') return response({ ...rest.pull, merged_at: null });
      if (op.resource === 'checks') return response(rest.checks);
      return response([]);
    });
    const reported = await f.reader.getIssue('demo', 4);
    expect(IssueDetail.parse(reported.data)).toMatchObject({ issue: { state: 'Closed' }, mergeEvidence: 'reported', reports: { progress: { status: 'available' } } });
    f.advance();
    f.process.mockImplementation(async (_id, op) => {
      if (op.kind === 'gh-api-get' && op.resource === 'issue') return response({ ...rest.issue, state: 'closed', labels: [] });
      if (op.kind === 'gh-api-get' && op.resource === 'comments') return response([comment(2, `${marker()}\n${kind('merged')}\n\n${reports.receipt}`)]);
      if (op.kind === 'gh-api-get' && op.resource === 'pull') return response(rest.pull);
      if (op.kind === 'gh-api-get' && op.resource === 'checks') return response(rest.checks);
      return response([]);
    });
    const verified = await f.reader.getIssue('demo', 4);
    expect(verified.data).toMatchObject({ issue: { state: 'Merged', provenance: 'verified' }, mergeEvidence: 'verified' });
    f.advance(); f.process.mockResolvedValue(response({}, 401));
    expect(await f.reader.getIssue('demo', 4)).toMatchObject({ state: 'stale', data: verified.data });
  });
  it('retains verified merge evidence stale when the same associated PR cannot be refreshed', async () => {
    const f = fakeReader();
    let denyPull = false, otherPr = false;
    f.process.mockImplementation(async (_id, op) => {
      if (op.kind !== 'gh-api-get') throw new Error('unexpected operation');
      if (op.resource === 'issue') return response({ ...rest.issue, state: 'closed', labels: [] });
      if (op.resource === 'comments') return response([comment(1, `${marker()}\n${block('scene', otherPr ? { ...reports.scene, pr_url: `https://github.com/${repo}/pull/43` } : reports.scene)}`)]);
      if (op.resource === 'pull') return denyPull ? response({}, 401) : response(rest.pull);
      if (op.resource === 'checks') return response(rest.checks);
      return response([]);
    });
    const verified = await f.reader.getIssue('demo', 4);
    expect(verified).toMatchObject({ state: 'available', data: { issue: { state: 'Merged', provenance: 'verified' } } });
    f.advance(); denyPull = true;
    const stale = await f.reader.getIssue('demo', 4);
    expect(stale).toMatchObject({ state: 'stale', lastSuccessfulAt: verified.lastSuccessfulAt,
      problems: [{ code: 'auth_denied' }], data: { issue: { state: 'Merged', provenance: 'verified' }, mergeEvidence: 'verified' } });
    f.advance(); otherPr = true;
    expect(await f.reader.getIssue('demo', 4)).toMatchObject({ state: 'stale',
      data: { issue: { state: 'Closed', provenance: 'github' }, mergeEvidence: 'unknown' } });
  });
  it('propagates the concrete safe comment-read problem through reports and the detail RPC projection', async () => {
    const f = fakeReader();
    let denyComments = false;
    f.process.mockImplementation(async (_id, op) => {
      if (op.kind !== 'gh-api-get') throw new Error('unexpected operation');
      if (op.resource === 'issue') return response(rest.issue);
      if (op.resource === 'comments') return denyComments ? response({}, 401) : response([comment(1, `${marker()}\n${block('progress', reports.progress)}`)]);
      return response([]);
    });
    const first = await f.reader.getIssue('demo', 4);
    expect(first.state).toBe('available');
    f.advance(); denyComments = true;
    const stale = await f.reader.getIssue('demo', 4);
    expect(stale).toMatchObject({ state: 'stale', problems: [{ source: 'github', code: 'auth_denied' }],
      data: { reports: { complete: false, selectedRunId: run, progress: first.data?.reports.progress,
        problems: [{ source: 'github', code: 'auth_denied' }] } } });
    expect(() => IssueDetail.parse(stale.data)).not.toThrow();
  });
  it('shows newly confirmed terminal facts even if report/dependency refresh is incomplete', async () => {
    const f = fakeReader();
    f.process.mockImplementation(async (_id, op) => response(op.kind === 'gh-api-get' && op.resource === 'issue' ? rest.issue : []));
    expect((await f.reader.getIssue('demo', 4)).data?.issue.state).toBe('Blocked');
    f.advance();
    f.process.mockImplementation(async (_id, op) => op.kind === 'gh-api-get' && op.resource === 'issue' ? response({ ...rest.issue, state: 'closed', labels: [] }) : response({}, 401));
    const result = await f.reader.getIssue('demo', 4);
    expect(result.state).toBe('stale'); expect(result.data?.issue.state).toBe('Closed');
    expect(result.data?.reports.complete).toBe(false);
  });
  it('records actual gh argv for every allowlisted endpoint and receives headers even on nonzero HTTP exits', async () => {
    const f = await fixture(); cleanups.push(f.cleanup);
    const bin = join(f.root, 'bin'); await mkdir(bin);
    const script = join(bin, 'gh');
    await writeFile(script, `#!${process.execPath}\nconsole.log(JSON.stringify(process.argv.slice(2)))\n`); await chmod(script, 0o755);
    vi.stubEnv('PATH', bin);
    const ports = new ReadPorts(await discover(f.entry)); cleanups.push(() => ports.dispose());
    const q = `repo:${repo} is:issue in:title "hero"`;
    expect(JSON.parse(await ports.search(q, 20))).toEqual(['api', '--hostname', 'github.com', '--method', 'GET', '--include',
      '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2022-11-28', 'search/issues',
      '-f', `q=${q}`, '-f', 'per_page=20', '-f', 'sort=updated', '-f', 'order=desc']);
    const operations: [ProcessOperation, string][] = [
      [{ kind: 'gh-api-get', resource: 'issues', state: 'all', order: 'updated_desc', page: 2 }, 'issues?state=all&sort=updated&direction=desc&per_page=100&page=2'],
      [{ kind: 'gh-api-get', resource: 'issues', state: 'open', order: 'updated_desc', page: 1 }, 'issues?state=open&sort=updated&direction=desc&per_page=100&page=1'],
      [{ kind: 'gh-api-get', resource: 'issues', state: 'closed', order: 'updated_desc', page: 1 }, 'issues?state=closed&sort=updated&direction=desc&per_page=100&page=1'],
      // The Runs/Blockers scope scans creation order ascending; browsing keeps updated descending.
      [{ kind: 'gh-api-get', resource: 'issues', state: 'open', order: 'created_asc', page: 1 }, 'issues?state=open&sort=created&direction=asc&per_page=100&page=1'],
      [{ kind: 'gh-api-get', resource: 'issues', state: 'open', label: 'good first issue', order: 'updated_desc', page: 3 }, 'issues?state=open&labels=good%20first%20issue&sort=updated&direction=desc&per_page=100&page=3'],
      [{ kind: 'gh-api-get', resource: 'issues', state: 'closed', label: 'type: bug', order: 'updated_desc', page: 1 }, 'issues?state=closed&labels=type%3A%20bug&sort=updated&direction=desc&per_page=100&page=1'],
      [{ kind: 'gh-api-get', resource: 'issues', state: 'open', label: 'bug ünïcode', order: 'updated_desc', page: 1 }, 'issues?state=open&labels=bug%20%C3%BCn%C3%AFcode&sort=updated&direction=desc&per_page=100&page=1'],
      [{ kind: 'gh-api-get', resource: 'comments', issue: 4, page: 3 }, 'issues/4/comments?per_page=100&page=3'],
      [{ kind: 'gh-api-get', resource: 'dependencies', issue: 4, page: 1 }, 'issues/4/dependencies/blocked_by?per_page=100&page=1'],
      [{ kind: 'gh-api-get', resource: 'issue', issue: 4, page: 1 }, 'issues/4'],
      [{ kind: 'gh-api-get', resource: 'orbi-pulls', issue: 42, page: 1 }, 'pulls?state=open&head=Example:orbi/Example-project-issue-42'],
      [{ kind: 'gh-api-get', resource: 'pull', pr: 42, page: 1 }, 'pulls/42'],
      [{ kind: 'gh-api-get', resource: 'checks', sha: 'a'.repeat(40), page: 1 }, `commits/${'a'.repeat(40)}/check-runs?per_page=100&page=1`],
    ];
    for (const [operation, endpoint] of operations) expect(JSON.parse(await ports.process('demo', operation))).toEqual(['api', '--hostname', 'github.com', '--method', 'GET', '--include', '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2022-11-28', `repos/${repo}/${endpoint}`]);
    for (const operation of [
      { kind: 'gh-api-get', resource: 'checks', sha: '../main', page: 1 }, { kind: 'gh-api-get', resource: 'pull', pr: 0, page: 1 }, { kind: 'gh-api-get', resource: 'comments', issue: -1, page: 1 },
      // Server-side state, label and order are closed enums; no arbitrary query text passes.
      { kind: 'gh-api-get', resource: 'issues', state: 'merged', order: 'updated_desc', page: 1 }, { kind: 'gh-api-get', resource: 'issues', state: 'open', label: 'bad,label', order: 'updated_desc', page: 1 },
      { kind: 'gh-api-get', resource: 'issues', state: 'open', label: 'ai-ready\n', order: 'updated_desc', page: 1 }, { kind: 'gh-api-get', resource: 'issues', state: 'open', label: 'x'.repeat(101), order: 'updated_desc', page: 1 },
      { kind: 'gh-api-get', resource: 'issues', state: 'open', order: 'created_desc', page: 1 }, { kind: 'gh-api-get', resource: 'issues', state: 'open', page: 1 },
      { kind: 'gh-api-get', resource: 'issues', state: 'open', order: 'updated_desc', page: 11 },
    ]) await expect(ports.process('demo', operation as ProcessOperation)).rejects.toThrow('unsafe_path');
    const http = response({}, 429, { 'Retry-After': '90' });
    await writeFile(script, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(http)});process.stderr.write('STDERR_CANARY');process.exit(1);`);
    expect(await ports.process('demo', operations[0][0])).toBe(http);
    for (const [diagnostic, reason] of [
      ['gh: Resource not accessible (HTTP 403)', 'forbidden'], ['gh: API rate limit exceeded (HTTP 403)', 'rate_limited'],
      ['gh: Too many requests (HTTP 429)', 'rate_limited'], ['gh: Internal Server Error (HTTP 500)', 'process_failed'],
    ]) {
      await writeFile(script, `#!${process.execPath}\nconsole.error(${JSON.stringify(diagnostic)});process.exitCode=1;`);
      await expect(ports.changeLabel('demo', repo, 42, 'add', 'ai-ready')).rejects.toThrow(reason);
    }
  });
  it('registers strict typed list/detail RPCs using only safe catalog ids', async () => {
    const f = await fixture(); cleanups.push(f.cleanup); discoveryHost(f.entry);
    const handlers = new Map<unknown, (input: any) => Promise<unknown>>();
    cleanups.push(contribute({ handle: (contract: unknown, handler: (input: any) => Promise<unknown>) => { handlers.set(contract, handler); } } as unknown as PluginServerContext));
    expect([...handlers.keys()]).toEqual([githubAccount, attentionList, homeOverview, blockersList, blockersRead, deploymentsList, deploymentsConfig, servicesBoard, servicesWork, servicesInventory, deploymentsMilestones, deploymentsCandidates, deploymentsAct, jobsList, issuesSuggest, issuesSuggestions, sessionsList, sessionsStart, workspaceShortcutStatus, issuesList, issuesSearch, issuesGet, issuesCommand, issuesAnswer, issuesCreate, issuesRelabel, issuesExplain, fleetRead, runsList, runsRead]);
    const process = vi.spyOn(ReadPorts.prototype, 'process').mockImplementation(async (_id, op) => response(op.kind === 'gh-api-get' && op.resource === 'issues' ? [rest.issue] : []));
    const result = issuesList.output.parse(await handlers.get(issuesList)!({ deploymentId: 'demo', page: 1 }));
    expect(result.data?.records[0].state).toBe('Blocked');
    expect(JSON.stringify(result)).not.toMatch(/BODY_CANARY|publisher-canary|repoDir/);
    await expect(handlers.get(issuesList)!({ deploymentId: 'unknown', page: 1 })).rejects.toThrow('deployment_unavailable');
    expect(process).toHaveBeenCalledTimes(1);
    expect(() => issuesList.input.parse({ deploymentId: 'demo', page: 1, url: 'https://evil.invalid' })).toThrow();
  });
});

import './helpers/host';
import { host } from './helpers/host';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { StatusDot } from '../client/ui';
import { Shell } from '../client/shell';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const screenProps = { theme: { colors: { accent: '#abc', accentForeground: '#eee', foreground: '#eee', foregroundMuted: '#aaa', surface0: '#111' } }, host: { id: 'host-a', label: 'Host A' }, layout: { compact: true, platform: 'web' }, params: { deploymentId: 'demo' }, route: 'issues', openScreen: vi.fn() } as unknown as React.ComponentProps<typeof Shell>;
// Label chips derive their own contrast foreground from the repository color, so
// they are the only Text exempt from the screen theme color.
const themedTexts = (renderer: ReactTestRenderer) => renderer.root.findAllByType('Text' as any).filter(node => {
  for (let current: typeof node | null = node; current; current = current.parent) if (current.props?.testID === 'orbi-label-chip') return false;
  return true;
});
const issueRoute = (issue: number) => ({ ...screenProps, params: { deploymentId: 'demo', issue: String(issue) } });
async function renderIssues(initial = screenProps) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<QueryClientProvider client={client}><Shell {...initial} /></QueryClientProvider>); });
  const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(2); }); };
  await settle(); await settle();
  cleanups.push(async () => { await act(async () => renderer.unmount()); client.clear(); });
  return { renderer, settle, client, rerender: async (props: typeof screenProps) => {
    await act(async () => renderer.update(<QueryClientProvider client={client}><Shell {...props} /></QueryClientProvider>));
    await settle(); await settle();
  } };
}
describe('Issues user journey', () => {
  it('safe_external_evidence_links', async () => {
    vi.useFakeTimers();
    host.openExternalUrl.mockReset().mockResolvedValue(undefined);
    const f = fakeReader();
    f.process.mockImplementation(async (_id, op) => {
      if (op.kind !== 'gh-api-get') throw new Error('unexpected operation');
      if (op.resource === 'issues') return response(op.page === 1 ? Array.from({ length: 100 }, (_, i) => ({ ...rest.issue, number: i + 1, html_url: `https://github.com/${repo}/issues/${i + 1}` })) : [{ ...rest.issue, number: 101, html_url: `https://github.com/${repo}/issues/101` }]);
      if (op.resource === 'issue') return response({ ...rest.issue, number: op.issue, html_url: `https://github.com/${repo}/issues/${op.issue}` });
      if (op.resource === 'comments') return response([comment(1, `${marker()}\n${block('scene', reports.scene)}`)]);
      if (op.resource === 'pull') return response({ ...rest.pull, merged_at: null });
      if (op.resource === 'checks') return response(rest.checks);
      return response([]);
    });
    const catalog = (selectedRepo = repo, id = 'demo', status = 'available') => ({ state: 'configured', entries: [{ id, label: 'Demo', repo: selectedRepo, status, problems: [] }], problems: [] });
    host.readCatalog.mockResolvedValue(catalog());
    host.readIssues.mockImplementation(async input => issuesList.output.parse(await f.reader.listIssues(input.deploymentId, input.page)));
    host.readIssue.mockImplementation(async input => issuesGet.output.parse(await f.reader.getIssue(input.deploymentId, input.issue)));
    const { renderer, settle, client, rerender } = await renderIssues();
    const links = () => renderer.root.findAll(node => node.type === ('ExternalLink' as any));
    const link = (kind: 'issue' | 'pull request', number: number, selectedRepo = repo) => links().find(node => node.props.accessibilityLabel === `Open ${selectedRepo} ${kind} ${number} on GitHub`)!;
    const rpcCounts = () => [host.readCatalog.mock.calls.length, host.readIssues.mock.calls.length, host.readIssue.mock.calls.length, f.process.mock.calls.length];
    expect(host.openExternalUrl).not.toHaveBeenCalled();
    await rerender(issueRoute(4));
    const issueLink = link('issue', 4);
    expect(issueLink).toBeDefined();
    expect(issueLink.props.accessibilityRole).toBe('link');
    expect(issueLink.findByType('Text' as any).props.style.color).toBe('#eee');
    const beforeOpen = rpcCounts();
    await act(async () => issueLink.props.onPress());
    expect(host.openExternalUrl).toHaveBeenLastCalledWith(`https://github.com/${repo}/issues/4`);
    expect(rpcCounts()).toEqual(beforeOpen);
    expect(host.readIssue).toHaveBeenLastCalledWith({ deploymentId: 'demo', issue: 4 });
    const prLink = link('pull request', 42);
    expect(prLink).toBeDefined();
    expect(prLink.findByType('Text' as any).props.style.color).toBe('#eee');
    const beforePr = rpcCounts();
    await act(async () => prLink.props.onPress());
    expect(host.openExternalUrl).toHaveBeenLastCalledWith(`https://github.com/${repo}/pull/42`);
    expect(rpcCounts()).toEqual(beforePr);
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Show Diagnostics' }).props.onPress());
    expect(JSON.stringify(renderer.toJSON())).toContain('(scene)');
    expect(JSON.stringify(renderer.toJSON())).toContain('Merge evidence: ');
    await rerender(screenProps);
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Next page' }).props.onPress()); await settle(); await settle();
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 2, state: 'open' });
    expect(link('pull request', 42)).toBeUndefined();
    expect(host.openExternalUrl).toHaveBeenCalledTimes(2);
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Previous page' }).props.onPress()); await settle(); await settle();
    expect(host.readIssues).toHaveBeenCalledWith({ deploymentId: 'demo', page: 1, state: 'open' });
    const detailKey = (hostId = 'host-a', selectedRepo = repo) => ['paseo-orbi', hostId, 'demo', `issues.get:${selectedRepo}:1`];
    await rerender(issueRoute(1));
    const detail = issuesGet.output.parse(client.getQueryData(detailKey()));
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Show Diagnostics' }).props.onPress());
    const setIssue = async (url: string, hostId = 'host-a', selectedRepo = repo) => {
      await act(async () => { client.setQueryData(detailKey(hostId, selectedRepo), issuesGet.output.parse({ ...detail, data: { ...detail.data!, issue: { ...detail.data!.issue, url }, reports: { ...detail.data!.reports, prIdentity: { status: 'missing' } } } })); });
      await settle();
    };
    // Both issue URLs and available PR identities must be exact canonical destinations.
    const invalidUrls = (kind: string, number: number) => [
      `https://github.com/Foreign/project/${kind}/${number}`, `https://user@github.com/${repo}/${kind}/${number}`,
      `https://github.com/${repo}/${kind}/${number}?next=evil`, `https://github.com/${repo}/${kind}/${number}#fragment`,
      `https://github.com/${repo}/${kind}/%${number}`, `https://github.com/${repo}/${kind}/0${number}`,
      `https://github.com/${repo}/${kind}/${number + 1}`, `https://github.com/${repo}/${kind}/${number}/`,
      `http://github.com/${repo}/${kind}/${number}`, `https://github.com:443/${repo}/${kind}/${number}`,
      `https://github.com.evil/${repo}/${kind}/${number}`, 'javascript:alert(1)', '', 'not a URL',
    ];
    for (const url of invalidUrls('issues', 1)) {
      await setIssue(url);
      expect(links()).toHaveLength(0);
      expect(JSON.stringify(renderer.toJSON())).toContain('Issue #');
    }
    await setIssue(`https://github.com/${repo}/issues/1`);
    await act(async () => { client.setQueryData(detailKey(), { ...client.getQueryData<object>(detailKey()), state: 'stale' }); }); await settle();
    expect(link('issue', 1)).toBeDefined(); // retained evidence still belongs to selected repo
    expect(JSON.stringify(renderer.toJSON())).toContain('Stale');
    expect(host.openExternalUrl).toHaveBeenCalledTimes(2);
    for (const url of invalidUrls('pull', 42)) {
      await act(async () => { client.setQueryData(detailKey(), issuesGet.output.parse({ ...detail, data: { ...detail.data!, reports: { ...detail.data!.reports, prIdentity: { status: 'available', number: 42, url, source: 'scene', runId: run } } } })); });
      await settle();
      expect(link('pull request', 42)).toBeUndefined();
      expect(JSON.stringify(renderer.toJSON())).toContain('PR identity: ');
    }
    for (const status of ['missing', 'invalid', 'conflict'] as const) {
      await act(async () => { client.setQueryData(detailKey(), issuesGet.output.parse({ ...detail, data: { ...detail.data!, reports: { ...detail.data!.reports, prIdentity: { status } } } })); });
      await settle();
      expect(link('pull request', 42)).toBeUndefined();
      expect(JSON.stringify(renderer.toJSON())).toContain(status);
    }
    // Error handling consumes rejection without leaking raw diagnostics or adding reads.
    const error = vi.spyOn(console, 'error'), warn = vi.spyOn(console, 'warn');
    host.openExternalUrl.mockRejectedValueOnce(new Error('OPENER_SECRET'));
    const beforeError = rpcCounts();
    await act(async () => link('issue', 1).props.onPress());
    const safeMessage = 'Could not open GitHub. Try again using the link.';
    expect(JSON.stringify(renderer.toJSON())).toContain(safeMessage);
    expect(JSON.stringify(renderer.toJSON())).not.toContain('OPENER_SECRET');
    expect(error).not.toHaveBeenCalled(); expect(warn).not.toHaveBeenCalled();
    expect(rpcCounts()).toEqual(beforeError);
    await act(async () => link('issue', 1).props.onPress()); // deliberate retry
    expect(host.openExternalUrl).toHaveBeenLastCalledWith(`https://github.com/${repo}/issues/1`);

    const setCatalog = async (selectedRepo: string, status = 'available', hostId = 'host-a') => {
      await act(async () => { client.setQueryData(['paseo-orbi', hostId, 'catalog', 'deployments.list'], { state: 'available', observedAt: new Date().toISOString(), lastSuccessfulAt: new Date().toISOString(), data: catalog(selectedRepo, 'demo', status), problems: [] }); });
      await settle();
    };
    const oldControl = link('issue', 1);
    host.readIssue.mockResolvedValue({ ...detail, data: null, state: 'unavailable', lastSuccessfulAt: null });
    await setCatalog('Other/project');
    await setIssue(`https://github.com/${repo}/issues/1`, 'host-a', 'Other/project');
    expect(JSON.stringify(renderer.toJSON())).toContain('Issue #');
    expect(links()).toHaveLength(0); // foreign evidence cannot navigate a different selected repo
    expect(JSON.stringify(renderer.toJSON())).not.toContain(safeMessage);
    for (const invalidRepo of ['owner/..', 'owner/.', 'owner/name/extra', 'owner%2fname/repo', 'owner/repo\n', '/repo', 'owner/', '-owner/repo', 'é/repo']) {
      await setCatalog(invalidRepo); await setIssue(`https://github.com/${invalidRepo}/issues/1`, 'host-a', invalidRepo);
      expect(JSON.stringify(renderer.toJSON())).toContain('Issue #');
      expect(links()).toHaveLength(0);
    }
    await setCatalog(repo, 'invalid_config');
    expect(links()).toHaveLength(0);
    await setCatalog(repo);
    await setIssue(`https://github.com/${repo}/issues/1`);
    expect(link('issue', 1)).not.toBe(oldControl);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(safeMessage);
    // Reused deployment/issue IDs on a different host/repo: activate ONLY newly mounted control.
    const originalHosts = host.hosts;
    host.hosts = [{ serverId: 'host-b', label: 'Host B', status: 'online' }];
    cleanups.push(() => { host.hosts = originalHosts; });
    host.readCatalog.mockResolvedValue(catalog('Other/project'));
    await rerender({ ...issueRoute(1), host: { ...screenProps.host, id: 'host-b' } });
    expect(links()).toHaveLength(0);
    await setIssue('https://github.com/Other/project/issues/1', 'host-b', 'Other/project');
    expect(JSON.stringify(renderer.toJSON())).toContain('Issue #');
    const newControl = link('issue', 1, 'Other/project');
    expect(newControl).toBeDefined(); expect(newControl).not.toBe(oldControl);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(safeMessage);
    const beforeNewOpen = rpcCounts();
    await act(async () => newControl.props.onPress());
    expect(host.openExternalUrl).toHaveBeenLastCalledWith('https://github.com/Other/project/issues/1');
    expect(rpcCounts()).toEqual(beforeNewOpen);
    expect(host.openExternalUrl).toHaveBeenCalledTimes(5); // no render/selection/error-handler navigation
    // SDK does not revoke retained callbacks or cancel already-dispatched opens; no such claim here.
    for (const text of themedTexts(renderer)) expect(['Refresh', 'Next', 'Previous'].includes(String(text.children[0])) ? ['#abc'] : ['#eee', '#aaa']).toContain(text.props.style.color);
  });
  it('opens safe selected repository, shows lifecycle evidence, paginates and inspects dependency/report uncertainty', async () => {
    vi.useFakeTimers();
    const f = fakeReader();
    f.process.mockImplementation(async (_id, op) => {
      if (op.kind !== 'gh-api-get') throw new Error('unexpected operation');
      if (op.resource === 'issues') return response(op.page === 1 ? Array.from({ length: 100 }, (_, i) => ({ ...rest.issue, number: i + 1 })) : [{ ...rest.issue, number: 101 }]);
      if (op.resource === 'issue') return response(rest.issue);
      if (op.resource === 'comments') return response([comment(1, `${marker()}\n${block('progress', reports.progress)}\n\nPROSE_CANARY`)]);
      if (op.resource === 'dependencies') return response({}, 404);
      return response([]);
    });
    host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, adapter: 'orbi-0.7.41-release', status: 'available', problems: [] }, { id: 'rejected', label: 'Rejected', repo: 'Other/repo', status: 'invalid_config', problems: [{ source: 'config', code: 'config_mismatch' }] }], problems: [] });
    host.readIssues.mockImplementation(input => f.reader.listIssues(input.deploymentId, input.page));
    host.readIssue.mockImplementation(input => f.reader.getIssue(input.deploymentId, input.issue));
    const { renderer, settle, rerender } = await renderIssues();
    let visible = JSON.stringify(renderer.toJSON());
    expect(visible).toContain('Blocked'); expect(visible).toContain('conflicting lifecycle labels');
    expect(visible).not.toContain('does not promise pickup'); expect(visible).toContain('Page ');
    expect(visible).toContain("The configuration does not match this deployment.");
    expect(renderer.root.findAll(node => node.props.accessibilityLabel === 'Select Rejected')).toHaveLength(0);
    await rerender(issueRoute(4));
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Show Diagnostics' }).props.onPress());
    visible = JSON.stringify(renderer.toJSON());
    expect(visible).toContain('unknown / incomplete or unavailable'); expect(visible).toContain('Reported run: '); expect(visible).toContain(run);
    expect(visible).not.toMatch(/TARGET_CANARY|PROSE_CANARY|BODY_CANARY/);
    await rerender(screenProps);
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Next page' }).props.onPress()); await settle(); await settle();
    expect(JSON.stringify(renderer.toJSON())).toContain('#');
    expect(host.readIssues).toHaveBeenCalledWith({ deploymentId: 'demo', page: 2, state: 'open' });
    expect(renderer.root.findByProps({ accessibilityLabel: 'Next page' }).props.disabled).toBe(true);
    for (const text of themedTexts(renderer)) expect(['Refresh', 'Next', 'Previous'].includes(String(text.children[0])) ? ['#abc'] : ['#eee', '#aaa']).toContain(text.props.style.color);
  });
  it('filters server-side state and one exact label, resets paging and keeps only meaningful labels in rows', async () => {
    vi.useFakeTimers(); vi.setSystemTime('2026-11-14T23:00:00Z');
    const record = (number: number, title: string) => ({ number, title, url: `https://github.com/${repo}/issues/${number}`,
      githubState: 'open' as const, updatedAt: '2026-10-15T06:20:00Z', labels: ['ai-ready', 'good first issue'],
      labelDetails: [{ name: 'ai-ready', role: 'queue', color: '#00ff00' }, { name: 'good first issue', color: '#0d1117' }],
      ...classifyIssue('open', ['ai-ready', 'good first issue']) });
    const observation = (page: number, state: 'open' | 'closed' | 'all', label: string | null) => issuesList.output.parse({
      state: 'available', observedAt: '2026-11-14T23:00:00Z', lastSuccessfulAt: '2026-11-14T23:00:00Z', problems: [],
      data: { repo, page, hasNextPage: page === 1, dependencyStatus: 'unknown', state, label,
        records: [record(page * 10 + 1, `${state.toUpperCase()}_${label ?? 'ALL'}_PAGE_${page}`)] },
    });
    host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
    host.readIssues.mockReset().mockImplementation(async input => observation(input.page, (input.state ?? 'open') as 'open' | 'closed' | 'all', input.label ?? null));
    const { renderer, settle, client } = await renderIssues();
    const press = async (label: string) => { await act(async () => renderer.root.findByProps({ accessibilityLabel: label }).props.onPress()); await settle(); await settle(); };
    const setLabelText = async (value: string) => { await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Exact label filter' }).props.onChangeText(value)); await settle(); };
    const text = () => renderer.root.findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
    // Open issues and all labels by default, requested server-side as state=open.
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 1, state: 'open' });
    expect(renderer.root.findByProps({ accessibilityLabel: 'State: Open' }).props.accessibilityState.expanded).toBe(false);
    expect(text()).toContain('OPEN_ALL_PAGE_1');
    expect(text()).toContain('All labels');
    expect(text()).toContain('good first issue');
    expect(text()).not.toContain('ai-ready');
    // Paging, then a state change starts a new page 1 in a now filtered observation.
    await press('Next page');
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 2, state: 'open' });
    expect(text()).toContain('OPEN_ALL_PAGE_2');
    await press('State: Open'); await press('Closed');
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 1, state: 'closed' });
    expect(text()).toContain('CLOSED_ALL_PAGE_1'); expect(text()).not.toContain('OPEN_ALL_PAGE_2');
    await press('State: Closed'); await press('All');
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 1, state: 'all' });
    await press('State: All'); await press('Closed');
    // One exact label shortcut and one exact literal label, both server-side only.
    await press('Label: All labels'); await press('ai-ready');
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 1, state: 'closed', label: 'ai-ready' });
    expect(text()).toContain('CLOSED_ai-ready_PAGE_1');
    await press('Label: ai-ready'); await press('Other label…');
    await setLabelText('good first issue');
    await press('Apply label filter');
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 1, state: 'closed', label: 'good first issue' });
    expect(text()).toContain('CLOSED_good first issue_PAGE_1');
    // An invalid exact label disables Apply and issues no read at all.
    const before = host.readIssues.mock.calls.length;
    await press('Label: good first issue'); await press('Other label…');
    await setLabelText('bad,label');
    expect(renderer.root.findByProps({ accessibilityLabel: 'Apply label filter' }).props.disabled).toBe(true);
    expect(text()).toContain('cannot contain commas');
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Apply label filter' }).props.onPress()); await settle();
    expect(host.readIssues).toHaveBeenCalledTimes(before);
    const filteredReads = host.readIssues.mock.calls.length;
    await press('Label: good first issue'); await press('All labels');
    expect(text()).toContain('CLOSED_ALL_PAGE_1');
    expect(host.readIssues).toHaveBeenCalledTimes(filteredReads);
    // Cache/observation identity includes state, label and page, so switching back
    // to a fresh observation is a cache hit rather than a new repository read.
    expect(client.getQueryData(['paseo-orbi', 'host-a', 'demo', `issues.list:${repo}:closed::1`])).toBeDefined();
    expect(client.getQueryData(['paseo-orbi', 'host-a', 'demo', `issues.list:${repo}:closed:ai-ready:1`])).toBeDefined();
    expect(client.getQueryData(['paseo-orbi', 'host-a', 'demo', `issues.list:${repo}:open::2`])).toBeDefined();
    const reads = host.readIssues.mock.calls.length;
    await press('State: Closed'); await press('Open');
    expect(text()).toContain('OPEN_ALL_PAGE_1');
    expect(host.readIssues).toHaveBeenCalledTimes(reads);
    // A retained page without issues still offers the pager for PR-heavy pages.
    await act(async () => { client.setQueryData(['paseo-orbi', 'host-a', 'demo', `issues.list:${repo}:open::1`], issuesList.output.parse({
      state: 'available', observedAt: '2026-11-14T23:00:00Z', lastSuccessfulAt: '2026-11-14T23:00:00Z', problems: [],
      data: { repo, page: 1, hasNextPage: true, dependencyStatus: 'unknown', state: 'open', label: null, records: [] } })); }); await settle();
    expect(text()).toContain('Pull-request entries are excluded; continue to the next page.');
    expect(renderer.root.findByProps({ accessibilityLabel: 'Next page' }).props.disabled).toBe(false);
  });
  it('names comment authentication failure on the selected issue and repairs it through detail Refresh', async () => {
    vi.useFakeTimers();
    const f = fakeReader();
    let denyComments = true;
    f.process.mockImplementation(async (_id, op) => {
      if (op.kind !== 'gh-api-get') throw new Error('unexpected operation');
      if (op.resource === 'issues') return response([rest.issue]);
      if (op.resource === 'issue') return response(rest.issue);
      if (op.resource === 'comments') return denyComments ? response({}, 401) : response([comment(1, `${marker()}\n${block('progress', reports.progress)}`)]);
      return response([]);
    });
    host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
    host.readIssues.mockImplementation(input => f.reader.listIssues(input.deploymentId, input.page));
    host.readIssue.mockImplementation(input => f.reader.getIssue(input.deploymentId, input.issue));
    const { renderer, settle, rerender } = await renderIssues();
    await rerender(issueRoute(4));
    expect(JSON.stringify(renderer.toJSON())).toContain("GitHub denied access.");
    expect(JSON.stringify(renderer.toJSON())).toContain("daemon user's existing gh authentication");
    expect(JSON.stringify(renderer.toJSON())).toContain('incomplete — current run not established');
    f.advance(); denyComments = false;
    await act(async () => renderer.root.findByProps({ testID: 'orbi-issues' }).findByProps({ accessibilityLabel: 'Refresh selected issue' }).props.onPress()); await settle(); await settle();
    expect(JSON.stringify(renderer.toJSON())).not.toContain('GitHub denied access.');
    expect(JSON.stringify(renderer.toJSON())).toContain(run);
    expect((await f.reader.readIssueReports('demo', 4)).problems).toEqual([]);
  });
  it('shows concrete auth repair with no empty success, then Refresh repairs the actual read path', async () => {
    vi.useFakeTimers();
    const f = fakeReader(); f.process.mockResolvedValue(response({}, 401));
    host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
    host.readIssues.mockImplementation(input => f.reader.listIssues(input.deploymentId, input.page));
    const { renderer, settle } = await renderIssues();
    expect(JSON.stringify(renderer.toJSON())).toContain("GitHub denied access.");
    expect(JSON.stringify(renderer.toJSON())).toContain("daemon user's existing gh authentication");
    expect(JSON.stringify(renderer.toJSON())).not.toContain('No issues on this observed page');
    f.advance(); f.process.mockResolvedValue(response([rest.issue]));
    await act(async () => renderer.root.findByProps({ testID: 'orbi-issues' }).findByProps({ accessibilityLabel: 'Refresh issue page' }).props.onPress()); await settle(); await settle();
    expect(JSON.stringify(renderer.toJSON())).toContain('#4 Browse issue evidence');
  });
  it('shows no GitHub repair step when every issue read succeeded', async () => {
    vi.useFakeTimers(); vi.setSystemTime('2026-11-14T23:00:00Z');
    host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
    const record = { number: 4, title: 'CLEAN_ROW_TITLE', url: `https://github.com/${repo}/issues/4`,
      githubState: 'open' as const, updatedAt: '2026-10-15T06:20:00Z', labels: ['ai-blocked'], ...classifyIssue('open', ['ai-blocked']) };
    host.readIssues.mockReset().mockResolvedValue(issuesList.output.parse({ state: 'available', observedAt: '2026-11-14T23:00:00Z',
      lastSuccessfulAt: '2026-11-14T23:00:00Z', problems: [], data: { repo, page: 1, hasNextPage: false, dependencyStatus: 'unknown', records: [record] } }));
    host.readIssue.mockReset().mockResolvedValue(issuesGet.output.parse({ state: 'available', observedAt: '2026-11-14T23:00:00Z',
      lastSuccessfulAt: '2026-11-14T23:00:00Z', problems: [], data: { issue: record,
        reports: selectReports(repo, 4, [comment(1, `${marker()}\n${block('progress', reports.progress)}`)], ['runner'], true),
        dependencies: { complete: true, observedAt: '2026-11-14T23:00:00Z', records: [], problems: [] }, mergeEvidence: 'unknown' } }));
    const { renderer, settle, rerender } = await renderIssues();
    const text = () => renderer.root.findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
    // A clean page read leaves no failure suggestion; the sentence belongs to a reported code.
    expect(text()).toContain('CLEAN_ROW_TITLE');
    expect(text()).not.toMatch(/auth_denied|rate_limited|gh authentication|reset gate/);
    await rerender(issueRoute(4));
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Show Diagnostics' }).props.onPress());
    expect(text()).toContain('Example/project#4');
    expect(text()).not.toMatch(/auth_denied|rate_limited|gh authentication|reset gate/);
  });
  it('shows only the rate-limit repair step for a rate-limited page read', async () => {
    vi.useFakeTimers(); vi.setSystemTime('2026-11-14T23:00:00Z');
    host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
    host.readIssues.mockReset().mockResolvedValue(issuesList.output.parse({ state: 'unavailable', observedAt: '2026-11-14T23:00:00Z',
      lastSuccessfulAt: null, problems: [{ source: 'github', code: 'rate_limited' }], data: null }));
    const { renderer } = await renderIssues();
    const lines = renderer.root.findAllByType('Text' as any).map(node => node.children.join(''));
    const text = lines.join('\n');
    expect(text).toContain("GitHub's limit was reached. Retrying in a minute.");
    expect(lines.filter(line => line === "Wait for GitHub's retry/reset time, then Refresh.")).toHaveLength(1);
    expect(text).not.toMatch(/auth_denied|gh authentication/);
  });
  it('shows the auth repair step only in the selected issue detail that reported it', async () => {
    vi.useFakeTimers(); vi.setSystemTime('2026-11-14T23:00:00Z');
    host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
    const record = { number: 4, title: 'CLEAN_ROW_TITLE', url: `https://github.com/${repo}/issues/4`,
      githubState: 'open' as const, updatedAt: '2026-10-15T06:20:00Z', labels: ['ai-blocked'], ...classifyIssue('open', ['ai-blocked']) };
    host.readIssues.mockReset().mockResolvedValue(issuesList.output.parse({ state: 'available', observedAt: '2026-11-14T23:00:00Z',
      lastSuccessfulAt: '2026-11-14T23:00:00Z', problems: [], data: { repo, page: 1, hasNextPage: false, dependencyStatus: 'unknown', records: [record] } }));
    // Only the detail read is denied; the page read that succeeded must stay free of repair copy.
    host.readIssue.mockReset().mockResolvedValue(issuesGet.output.parse({ state: 'unavailable', observedAt: '2026-11-14T23:00:00Z',
      lastSuccessfulAt: null, problems: [{ source: 'github', code: 'auth_denied' }], data: null }));
    const { renderer, settle, rerender } = await renderIssues();
    const lines = () => renderer.root.findAllByType('Text' as any).map(node => node.children.join(''));
    const auth = "Ask the operator to repair the daemon user's existing gh authentication or permissions, then Refresh.";
    expect(lines().join('\n')).not.toMatch(/auth_denied|gh authentication/);
    await rerender(issueRoute(4));
    const visible = lines();
    expect(visible.join('\n')).toContain("GitHub denied access.");
    expect(visible.filter(line => line === auth)).toHaveLength(1);
    expect(visible.indexOf(auth)).toBeGreaterThan(visible.indexOf('Issue #4'));
    expect(visible.join('\n')).not.toContain('Wait for GitHub');
  });
});

it('keeps lifecycle status and bounded chips inside each row and debounces title lookup', async () => {
  vi.useFakeTimers();
  const now = new Date().toISOString();
  const row = (number: number, role: string, name: string, ...extra: string[]) => ({
    number, title: 'Landing hero', url: `https://github.com/${repo}/issues/${number}`, githubState: 'open', updatedAt: now,
    labels: [name, ...extra], ...classifyIssue('open', [name]),
    labelDetails: [{ name, role, color: '#abcdef' }, ...extra.map(name => ({ name, role: name === 'p1' ? 'priority' : undefined, color: '#ffffff' }))],
  });
  const records = [row(599, 'in_progress', 'ai-in-progress'), row(600, 'queue', 'ai-ready', 'design', 'p1'),
    row(601, 'queue', 'ai-ready', 'design', 'p1', 'copy')];
  const page = { state: 'available', observedAt: now, lastSuccessfulAt: now, problems: [],
    data: { repo, page: 1, hasNextPage: false, dependencyStatus: 'unknown', records } };
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
  host.readIssues.mockResolvedValue(issuesList.output.parse(page));
  host.searchIssues.mockReset().mockResolvedValue(issuesSearch.output.parse({ ...page, data: { ...page.data, records: records.slice(0, 1) } }));
  const { renderer, settle } = await renderIssues();
  const rows = () => renderer.root.findAllByType('Pressable' as any).filter(node => node.props.accessibilityLabel?.startsWith('#'));
  expect(rows().map(node => node.findAllByType('Text' as any).map(text => text.children.join('')))).toEqual([
    ['#599 Landing hero', 'In progress · just now'], ['#600 Landing hero', 'Queued · just now', 'design', 'p1'],
    ['#601 Landing hero', 'Queued · just now', 'design', 'p1', '+1'],
  ]);
  expect(rows()[0].findByType(StatusDot).props.tone).toBe('running');
  expect(rows()[1].findByType(StatusDot).props.tone).toBe('waiting');
  const type = async (value: string) => act(async () => renderer.root.findByProps({ accessibilityLabel: 'Search issues or #number' }).props.onChangeText(value));
  await type('her'); await settle(); await type('hero');
  await act(async () => { await vi.advanceTimersByTimeAsync(499); });
  expect(host.searchIssues).not.toHaveBeenCalled();
  await settle(); await settle();
  expect(host.searchIssues).toHaveBeenCalledExactlyOnceWith({ deploymentId: 'demo', text: 'hero' });
  expect(rows()).toHaveLength(1);
  await type(''); await settle();
  expect(rows()).toHaveLength(3);
});

it('shows compact issues, bounds paging and routes rows and exact numbers to standalone detail', async () => {
  vi.useFakeTimers(); vi.setSystemTime('2026-11-14T23:00:00Z');
  const catalog = { state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] };
  const record = (number: number, title: string) => ({ number, title, url: `https://github.com/${repo}/issues/${number}`,
    githubState: 'open' as const, updatedAt: '2026-10-15T06:20:00Z', labels: ['ai-blocked'], ...classifyIssue('open', ['ai-blocked']) });
  const pageFor = (page: number) => issuesList.output.parse({ state: 'available', observedAt: '2026-11-14T23:00:00Z', lastSuccessfulAt: '2026-11-14T23:00:00Z', problems: [],
    data: { repo, page, hasNextPage: true, dependencyStatus: 'unknown', records: Array.from({ length: 10 }, (_, i) => record(i + 1, `PAGE_${page}_TITLE`)) } });
  const detailFor = (number: number, title: string) => issuesGet.output.parse({ state: 'available', observedAt: '2026-11-14T23:00:00Z', lastSuccessfulAt: '2026-11-14T23:00:00Z', problems: [],
    data: { issue: record(number, title),
      reports: selectReports(repo, number, [comment(1, `${marker()}\n${block('progress', reports.progress)}`)], ['runner'], true),
      dependencies: { complete: true, observedAt: '2026-11-14T23:00:00Z', records: [], problems: [] }, mergeEvidence: 'unknown' } });
  host.readCatalog.mockResolvedValue(catalog);
  host.readIssues.mockReset().mockImplementation(async input => pageFor(input.page));
  host.readIssue.mockReset();
  host.readIssue.mockImplementation(async input => input.issue === 999 ? Promise.reject(new Error('NETWORK_SECRET')) : detailFor(input.issue, `DETAIL_${input.issue}_TITLE`));
  const { renderer, settle, rerender } = await renderIssues();
  const press = async (label: string) => { await act(async () => renderer.root.findByProps({ accessibilityLabel: label }).props.onPress()); await settle(); await settle(); };
  const input = () => renderer.root.findByProps({ accessibilityLabel: 'Search issues or #number' });
  const setInput = async (value: string) => { await act(async () => input().props.onChangeText(value)); await settle(); };
  const text = () => renderer.root.findAllByType('Text' as any).map(n => n.children.join('')).join('\n');
  const list = () => renderer.root.findByProps({ testID: 'orbi-issues' });
  const lines = list().findAllByType('Text' as any).map(node => node.children.join(''));
  expect(lines.slice(0, lines.indexOf('#1 PAGE_1_TITLE') + 1)).toEqual([
    'New issue', 'Suggest', 'Search issues or #number', 'Open ▾', 'All labels ▾', 'Refresh', '#1 PAGE_1_TITLE',
  ]);
  expect(text()).toContain('Blocked · 30d ago');
  expect(text()).not.toMatch(/does not promise pickup|complete active scope|dependencies unknown/);
  expect(list().findByProps({ testID: 'orbi-issue-filters' }).props.style.flexDirection).toBe('row');
  expect(list().findAllByType('TextInput' as any)).toHaveLength(1);
  const buttons = list().findAllByType('Pressable' as any);
  expect(buttons.filter(node => node.props.accessibilityLabel.startsWith('#'))).toHaveLength(10);
  for (const button of buttons) {
    const style = button.props.style({ pressed: false });
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
    expect(style.minWidth).toBeGreaterThanOrEqual(44);
  }
  await press('#1 PAGE_1_TITLE, Blocked · 30d ago');
  expect(screenProps.openScreen).toHaveBeenLastCalledWith({ screenId: 'issues', params: { deploymentId: 'demo', issue: '1' } });
  expect(host.readIssue).not.toHaveBeenCalled();
  expect(text()).not.toContain('Merge evidence');
  for (let index = 0; index < 9; index++) await press('Next page');
  expect(text()).toContain('Limit');
  expect(renderer.root.findByProps({ accessibilityLabel: 'Next page' }).props.disabled).toBe(true);
  const calls = vi.mocked(screenProps.openScreen).mock.calls.length;
  for (const value of ['', '0', '007', '-1', '4.5', 'abc', String(Number.MAX_SAFE_INTEGER + 1)]) {
    await setInput(value);
    expect(text()).not.toMatch(/Open #/);
  }
  expect(screenProps.openScreen).toHaveBeenCalledTimes(calls);
  await setInput('#42'); await press('Open #42');
  expect(screenProps.openScreen).toHaveBeenLastCalledWith({ screenId: 'issues', params: { deploymentId: 'demo', issue: '42' } });
  expect(host.readIssue).not.toHaveBeenCalled();
  await rerender(issueRoute(42));
  expect(text()).toContain('Issue #42');
  expect(text()).toContain('DETAIL_42_TITLE');
  expect(text()).not.toMatch(/PAGE_|Issue number|Next page/);
  expect(host.readIssues).toHaveBeenCalledTimes(10);
  await rerender(issueRoute(999));
  expect(text()).toContain('Unavailable');
  expect(text()).not.toContain('NETWORK_SECRET');
});

it('ignores a late detail response for a previous issue number', async () => {
  vi.useFakeTimers(); vi.setSystemTime('2026-11-14T23:00:00Z');
  const catalog = { state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] };
  const record = (number: number, title: string) => ({ number, title, url: `https://github.com/${repo}/issues/${number}`,
    githubState: 'open' as const, updatedAt: '2026-10-15T06:20:00Z', labels: ['ai-blocked'], ...classifyIssue('open', ['ai-blocked']) });
  const detailFor = (number: number, title: string) => issuesGet.output.parse({ state: 'available', observedAt: '2026-11-14T23:00:00Z', lastSuccessfulAt: '2026-11-14T23:00:00Z', problems: [],
    data: { issue: record(number, title),
      reports: selectReports(repo, number, [comment(1, `${marker()}\n${block('progress', reports.progress)}`)], ['runner'], true),
      dependencies: { complete: true, observedAt: '2026-11-14T23:00:00Z', records: [], problems: [] }, mergeEvidence: 'unknown' } });
  host.readCatalog.mockResolvedValue(catalog);
  host.readIssues.mockReset().mockResolvedValue(issuesList.output.parse({ state: 'available', observedAt: '2026-11-14T23:00:00Z', lastSuccessfulAt: '2026-11-14T23:00:00Z', problems: [],
    data: { repo, page: 1, hasNextPage: false, dependencyStatus: 'unknown', records: [record(4, 'ROW_FOUR_TITLE')] } }));
  host.readIssue.mockReset();
  let finishFour!: (value: unknown) => void;
  host.readIssue.mockImplementationOnce(() => new Promise(resolve => { finishFour = resolve; })).mockResolvedValueOnce(detailFor(5, 'DETAIL_FIVE_TITLE'));
  const { renderer, settle, rerender } = await renderIssues();
  const text = () => renderer.root.findAllByType('Text' as any).map(n => n.children.join('')).join('\n');
  await rerender(issueRoute(4));
  await rerender(issueRoute(5));
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Show Diagnostics' }).props.onPress());
  expect(text()).toContain('Example/project#5');
  await act(async () => finishFour(detailFor(4, 'LATE_FOUR_TITLE'))); await settle(); await settle();
  expect(text()).toContain('Example/project#5');
  expect(text()).not.toContain('Example/project#4');
});

it('repository_change_separates_pending_lists_details_and_late_reads', async () => {
  vi.useFakeTimers(); vi.setSystemTime('2026-11-14T23:00:00Z');
  const f = fakeReader();
  f.process.mockImplementation(async (_id, op) => {
    if (op.kind !== 'gh-api-get') throw new Error('unexpected operation');
    if (op.resource === 'issues') return response([rest.issue]);
    if (op.resource === 'issue') return response(rest.issue);
    if (op.resource === 'comments') return response([comment(1, `${marker()}\n${block('progress', reports.progress)}`)]);
    return response([]);
  });
  const aPage = issuesList.output.parse(await f.reader.listIssues('demo', 1));
  const aDetail = issuesGet.output.parse(await f.reader.getIssue('demo', 4));
  aPage.data!.records[0].title = 'A_ISSUE_TITLE'; aDetail.data!.issue.title = 'A_ISSUE_TITLE';
  aDetail.data!.reports.selectedRunId = 'aaaaaaaa';
  const bPage = issuesList.output.parse({ ...aPage, data: { ...aPage.data!, repo: 'Reassigned/project', records: [
    { ...aPage.data!.records[0], title: 'B_ISSUE_TITLE', url: 'https://github.com/Reassigned/project/issues/4' },
  ] } });
  const bIdentity = JSON.parse(JSON.stringify(aDetail).replaceAll(repo, 'Reassigned/project'));
  const bDetail = issuesGet.output.parse({ ...bIdentity, data: { ...bIdentity.data, issue: bPage.data!.records[0],
    reports: { ...bIdentity.data.reports, selectedRunId: 'bbbbbbbb' } } });
  const catalog = (repo: string) => ({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
  host.readCatalog.mockResolvedValue(catalog(repo)); host.readIssues.mockReset().mockResolvedValue(aPage); host.readIssue.mockReset().mockResolvedValue(aDetail);
  const { renderer, settle, client, rerender } = await renderIssues();
  const text = () => renderer.root.findAllByType('Text' as any).map(n => n.children.join('')).join('\n');
  await rerender(issueRoute(4));
  expect(text()).toContain('A_ISSUE_TITLE'); expect(text()).toContain('Reported run: aaaaaaaa');
  let finishA!: (value: unknown) => void;
  host.readIssue.mockImplementationOnce(() => new Promise(resolve => { finishA = resolve; }));
  await act(async () => { renderer.root.findByProps({ testID: 'orbi-issues' }).findByProps({ accessibilityLabel: 'Refresh selected issue' }).props.onPress(); }); await settle();
  await rerender(screenProps);
  let finishList!: (value: unknown) => void, rejectDetail!: (error: Error) => void;
  host.readIssues.mockImplementationOnce(() => new Promise(resolve => { finishList = resolve; }));
  host.readIssue.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectDetail = reject; }));
  await act(async () => { client.setQueryData(['paseo-orbi', 'host-a', 'catalog', 'deployments.list'], {
    state: 'available', observedAt: new Date().toISOString(), lastSuccessfulAt: new Date().toISOString(), problems: [], data: catalog('Reassigned/project'),
  }); }); await settle(); await settle();
  expect(host.readIssues).toHaveBeenCalledTimes(2);
  expect(host.readIssues).toHaveBeenLastCalledWith(issuesList.input.parse({ deploymentId: 'demo', page: 1 }));
  expect(text()).toContain('Loading'); expect(text()).not.toContain('A_ISSUE_TITLE'); expect(text()).not.toContain('aaaaaaaa');
  expect(renderer.root.findAll(node => node.type === ('ExternalLink' as any))).toHaveLength(0);
  await act(async () => finishList(bPage)); await settle(); await settle();
  expect(text()).toContain('B_ISSUE_TITLE');
  await rerender(issueRoute(4));
  // B must start even while A's same-issue transport is still pending.
  expect(host.readIssue).toHaveBeenCalledTimes(3);
  expect(host.readIssue).toHaveBeenLastCalledWith(issuesGet.input.parse({ deploymentId: 'demo', issue: 4 }));
  expect(text()).not.toContain('aaaaaaaa');
  await act(async () => finishA({ ...aDetail, data: { ...aDetail.data!, reports: { ...aDetail.data!.reports, selectedRunId: 'deadbeef' } } })); await settle();
  expect(text()).not.toContain('deadbeef'); expect(text()).not.toContain('A_ISSUE_TITLE');
  expect(client.getQueryData(['paseo-orbi', 'host-a', 'demo', `issues.get:${repo}:4`])).toEqual(aDetail);
  await act(async () => rejectDetail(new Error('transport unavailable'))); await settle();
  expect(text()).toContain('Unavailable'); expect(text()).toContain("Refresh failed. Try again."); expect(text()).not.toContain('aaaaaaaa');
  const refreshDetail = async () => { await act(async () => { await renderer.root.findByProps({ testID: 'orbi-issues' }).findByProps({ accessibilityLabel: 'Refresh selected issue' }).props.onPress(); }); await settle(); };
  host.readIssue.mockResolvedValue(bDetail); await refreshDetail();
  expect(text()).toContain('Reported run: bbbbbbbb');
  expect(text()).not.toContain(`https://github.com/${repo}/`);
  host.readIssue.mockRejectedValue(new Error('transport unavailable')); await refreshDetail();
  expect(text()).toContain('Stale'); expect(text()).toContain('Reported run: bbbbbbbb'); expect(text()).not.toContain('aaaaaaaa');
  expect(renderer.root.findByProps({ accessibilityLabel: 'Open Reassigned/project issue 4 on GitHub' })).toBeDefined();
});

it('reads_a_complete_reported_run_in_place_and_keeps_incomplete_reports_as_text', async () => {
  host.readRun.mockReset().mockRejectedValue(new Error('unavailable'));
  vi.useFakeTimers();
  const f = fakeReader();
  f.process.mockImplementation(async (_id, op) => {
    if (op.kind !== 'gh-api-get') throw new Error('unexpected operation');
    if (op.resource === 'issues') return response([rest.issue]);
    if (op.resource === 'issue') return response(rest.issue);
    if (op.resource === 'comments') return response([comment(1, `${marker()}\n${block('progress', reports.progress)}`)]);
    if (op.resource === 'dependencies') return response({}, 404);
    return response([]);
  });
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
  host.readIssues.mockImplementation(input => f.reader.listIssues(input.deploymentId, input.page));
  host.readIssue.mockImplementation(input => f.reader.getIssue(input.deploymentId, input.issue));
  const openScreen = vi.fn(), client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<QueryClientProvider client={client}><Shell {...issueRoute(4)} openScreen={openScreen} /></QueryClientProvider>); });
  cleanups.push(async () => { await act(async () => renderer.unmount()); client.clear(); });
  const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(2); }); };
  await settle(); await settle();
  const text = () => renderer.root.findAllByType('Text' as any).map(n => n.children.join('')).join('\n');
  expect(text()).toContain(`Reported run: ${run}; reports complete`);
  expect(host.readRun).toHaveBeenCalledExactlyOnceWith({ deploymentId: 'demo', issue: 4, runId: run });
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Show Run activity' }).props.onPress());
  expect(host.readRun).toHaveBeenCalledTimes(1);
  // Incomplete reports cannot establish a run, even with a retained id.
  const key = ['paseo-orbi', 'host-a', 'demo', `issues.get:${repo}:4`];
  const detail = issuesGet.output.parse(client.getQueryData(key));
  const setReports = async (reports: object) => {
    await act(async () => { client.setQueryData(key, issuesGet.output.parse({ ...detail, data: { ...detail.data!, reports } })); });
    await settle();
  };
  await setReports({ ...detail.data!.reports, complete: false, selectedRunId: null });
  expect(text()).toContain('No run selected.');
  expect(text()).toContain('Reported run: unknown; reports incomplete — current run not established; retained evidence may be stale');
  await setReports({ ...detail.data!.reports, complete: false, selectedRunId: run });
  expect(text()).toContain('No run selected.');
  expect(text()).toContain(`Reported run: ${run}; reports incomplete — current run not established; retained evidence may be stale`);
  await setReports({ ...detail.data!.reports, complete: true, selectedRunId: null });
  expect(text()).toContain('No run selected.');
  expect(text()).toContain('Reported run: unknown; reports complete');
  expect(host.readRun).toHaveBeenCalledTimes(1);
  expect(openScreen).not.toHaveBeenCalled();
});

it('renders recorded base-CI, scene round and receipt values only while their status is available', async () => {
  vi.useFakeTimers();
  const f = fakeReader();
  const comments = [
    comment(1, `${marker()}\n${kind('failure')}\n${block('failure', reports.failure)}\n${block('base-ci-red', reports.baseCi)}`),
    comment(2, `${marker()}\n${kind('review-round')}\n${block('scene', reports.scene)}`),
    comment(3, `${marker()}\n${kind('merged')}\nReadable merged PROSE_CANARY\n\n${reports.receipt}`),
  ];
  f.process.mockImplementation(async (_id, op) => {
    if (op.kind !== 'gh-api-get') throw new Error('unexpected operation');
    if (op.resource === 'issues') return response([rest.issue]);
    if (op.resource === 'issue') return response(rest.issue);
    if (op.resource === 'comments') return response(comments);
    if (op.resource === 'pull') return response({ ...rest.pull, merged_at: null });
    if (op.resource === 'checks') return response(rest.checks);
    return response([]);
  });
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
  host.readIssues.mockImplementation(input => f.reader.listIssues(input.deploymentId, input.page));
  host.readIssue.mockImplementation(input => f.reader.getIssue(input.deploymentId, input.issue));
  const { renderer, settle, client, rerender } = await renderIssues();
  const text = () => renderer.root.findAllByType('Text' as any).map(n => n.children.join('')).join('\n');
  await rerender(issueRoute(4));
  const reads = () => [host.readCatalog.mock.calls.length, host.readIssues.mock.calls.length, host.readIssue.mock.calls.length, f.process.mock.calls.length];
  const before = reads();
  await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Show Diagnostics' }).props.onPress());
  // The validated base-CI, scene and receipt values arrive in issues.get and are rendered from there.
  expect(text()).toContain('Base CI: waiting; PR #42');
  expect(text()).toContain(waitGuidance('waiting'));
  expect(text()).toContain('Scene review_round: 2');
  expect(text()).toContain(`Reported receipt: merge_commit ${'b'.repeat(40)}; review_rounds 2; commits 3; external_commits 0; run_id ${run}`);
  expect(text()).toContain('Merge evidence: reported. Receipts and labels alone do not verify a merge.');
  expect(text()).toContain(`mergedReceipt: ${repo}#4`);
  // No check names, check output or transported prose from any report source.
  expect(text()).not.toMatch(/typecheck|PROSE_CANARY|TARGET_CANARY|OUTPUT_CANARY/);
  expect(reads()).toEqual(before);
  const key = ['paseo-orbi', 'host-a', 'demo', `issues.get:${repo}:4`];
  const detail = issuesGet.output.parse(client.getQueryData(key));
  const setReports = async (value: object) => {
    await act(async () => { client.setQueryData(key, issuesGet.output.parse({ ...detail, data: { ...detail.data!, reports: value } })); });
    await settle();
  };
  const attr = detail.data!.reports.attribution!;
  const noReceiptValues = () => {
    expect(text()).not.toContain('merge_commit');
    expect(text()).not.toContain('commits');
    expect(text()).not.toContain('run_id');
  };
  const noValues = () => {
    expect(text()).not.toContain('Base CI: waiting');
    expect(text()).not.toContain(waitGuidance('waiting'));
    expect(text()).not.toContain('review_round');
    noReceiptValues();
  };
  for (const status of ['missing', 'invalid', 'unsupported'] as const) {
    await setReports({ ...detail.data!.reports,
      baseCi: { status, attribution: status === 'missing' ? null : attr },
      scene: { status, attribution: status === 'missing' ? null : attr },
      mergedReceipt: { status, attribution: status === 'missing' ? null : attr } });
    expect(text()).toContain(`Scene: ${status}; Base CI: ${status}; Receipt: ${status}`);
    noValues(); // status only: no values and no fabricated zeros
  }
  // A valid scene cannot lend values to a malformed receipt (and vice versa).
  await setReports({ ...detail.data!.reports, mergedReceipt: { status: 'invalid', attribution: attr } });
  expect(text()).toContain('Scene review_round: 2');
  expect(text()).toContain('Base CI: waiting; PR #42');
  expect(text()).toContain('Receipt: invalid');
  noReceiptValues(); // a malformed receipt cannot borrow the valid scene's values
  expect(text()).toContain('mergedReceipt: Example/project#4');
  expect(reads()).toEqual(before);
  expect(JSON.stringify(renderer.toJSON())).not.toMatch(/PROSE_CANARY|TARGET_CANARY/);
});

import explain from './fixtures/github/explain.json';
it('explains only on selection and refresh, retaining attempts on scoped failures', async () => {
  vi.useFakeTimers();
  const now = new Date().toISOString();
  const available = (data: unknown) => ({ state: 'available', observedAt: now, lastSuccessfulAt: now, problems: [], data });
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
  const issue = { ...explain.issue, ...classifyIssue('open', ['ai-ready']), updatedAt: now };
  host.readIssues.mockResolvedValue(available({ repo, page: 1, records: [issue] }));
  host.readIssue.mockResolvedValue(available({ issue, reports: select([]), dependencies: { complete: true, records: [] }, mergeEvidence: 'unknown' }));
  host.explain.mockClear().mockResolvedValueOnce(available(explain));
  const { renderer, settle } = await renderIssues(issueRoute(4));
  const press = async (accessibilityLabel: string) => { await act(async () => renderer.root.findByProps({ accessibilityLabel }).props.onPress()); await settle(); await settle(); };
  const text = () => renderer.root.findAllByType('Text' as any).map(n => n.children.join('')).join('\n');
  await press('Show Diagnostics');
  expect(text()).toContain('Merge evidence: unknown');
  expect(host.explain).toHaveBeenCalledWith({ deploymentId: 'demo', issue: 4 });
  expect(text()).toMatch(/Waiting for.*#12/s);
  expect(text()).toMatch(/bob.*22222222.*merged.*review rounds: 2.*alice.*11111111.*failed.*Pull request checks failed/s);
  for (const attempt of explain.attempts) expect(renderer.root.findAll(n => n.props.href === attempt.pr_url).length).toBeGreaterThan(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(31000); });
  expect(host.explain).toHaveBeenCalledTimes(1);
  for (const code of ['rate_limited', 'unsupported_version']) {
    host.explain.mockResolvedValueOnce({ ...available(null), state: 'unavailable', lastSuccessfulAt: null, problems: [{ source: 'orbi', code }] });
    await press('Refresh selected issue');
    expect(host.explain).toHaveBeenLastCalledWith({ deploymentId: 'demo', issue: 4, manualRefresh: true });
    expect(text()).toContain(code === 'rate_limited' ? "GitHub's limit was reached. Retrying in a minute." : 'This version of Orbi is not supported.');
    expect(text()).toContain('Merge evidence: unknown');
    expect(text()).toMatch(/Stale.*11111111/s);
  }
});

it('runs explain v3 for the authorized issue and projects only public facts', async () => {
  const f = await fixture(); cleanups.push(f.cleanup); discoveryHost(f.entry);
  const handlers = new Map();
  cleanups.push(contribute({ handle: (contract: unknown, handler: unknown) => handlers.set(contract, handler) } as unknown as PluginServerContext));
  await mkdir(join(f.deployHome, '.orbi/bin'), { recursive: true });
  const binary = join(f.deployHome, '.orbi/bin/orbi');
  const write = (doc: unknown) => writeFile(binary, `#!${process.execPath}\nif(process.argv.slice(2).join(' ') !== 'explain 4 --json') process.exit(1);console.log(JSON.stringify(${JSON.stringify(doc)}));`, { mode: 0o755 });
  const read = async () => issuesExplain.output.parse(await handlers.get(issuesExplain)({ deploymentId: 'demo', issue: 4 }));
  await write({ ...explain, path: '/private', claim: { ...explain.claim, reasons: [{ ...explain.claim.reasons[0], pid: 7 }] } });
  expect((await read()).data).toEqual({ claim: explain.claim, resume: null, attempts: explain.attempts });
  const resume = { state: 'waiting', reasons: [{ code: 'checks_pending' }], keep: { worktree: true, pr_url: explain.attempts[0].pr_url } };
  await write({ ...explain, claim: null, resume: { ...resume, keep: { ...resume.keep, path: '/private' } } });
  expect((await read()).data?.resume).toEqual(resume);
  await write({ ...explain, version: 4 });
  expect((await read()).problems).toEqual([{ source: 'orbi', code: 'unsupported_version' }]);
  await write({ ...explain, claim: null, resume: { state: 'waiting', reasons: [{ code: 'checks_pending' }], keep: { worktree: '/private', pr_url: null } } });
  expect((await read()).problems).toEqual([{ source: 'orbi', code: 'invalid_response' }]);
});

describe('stop decisions', () => {
  const prompt = { id: 'q1', summary: 'Missing policy', question: 'Which policy?' };
  const question = { schema: 1, decision_class: 'missing_info', question: prompt };
  const answer = { q: 'q1', action: 'accept', value: 'Local', by: 'runner' };
  const stop = `${marker()}\n${kind('failure')}\n${block('failure', reports.failure)}\n`;
  const first = comment(2, stop + block('question', question));
  it('keeps the trusted stop link and both full options without forwarding option URLs', () => {
    const options = [
      { label: 'Local', description: 'Keep local', consequence: 'Requeue', recommended: true, reason: 'Safer', action: 'amend_requeue' },
      { label: 'Review', description: 'Review manually', recommended: false, action: 'link' },
    ];
    const html_url = `https://github.com/${repo}/issues/4#issuecomment-2`;
    const data = { ...prompt, details: 'Two policies', options: [options[0], { ...options[1], url: 'https://example.com' }] };
    const record = { ...comment(2, stop + block('question', { ...question, question: data })), html_url };
    const result = select([record, comment(3, block('answer', answer))]);
    expect(result.questionUrl).toBe(html_url);
    expect(result.question).toMatchObject({ status: 'available', data: { ...data, options, kind: 'choice' } });
    expect(JSON.stringify(result)).not.toContain('example.com');
  });
  it('matches only newer trusted formal answers to the selected stop', () => {
    const reply = block('answer', answer);
    const ignored = [comment(1, reply), comment(4, reply, 'attacker'), comment(5, `> ${reply}`), comment(6, `~~~\n${reply}\n~~~`), comment(7, block('answer', { ...answer, q: 'q2' }))];
    expect(select([first, ...ignored]).answer.status).toBe('missing');
    expect(select([first, comment(3, reply), ...ignored]).answer).toMatchObject({ status: 'available', attribution: { commentId: 3 }, data: answer });
    expect(select([first, comment(3, reply), comment(4, `${marker()}\n${block('answer', { ...answer, action: 'cancel', value: false })}`)]).answer).toMatchObject({ data: { action: 'cancel', value: false } });
    for (const newer of [stop, stop + '> ' + block('question', question), stop + '~~~\n' + block('question', question) + '\n~~~', marker('abcd1234')]) {
      expect(select([first, comment(3, newer)]).question.status).toBe('missing');
    }
  });
  it('recognizes the pinned failure writer tail without accepting copied or duplicate markers', () => {
    const token = block('question', question);
    const tail = `Readable question\n\n${token}\n\nNeed help? Join the Orbi community: https://t.me/+kJRTTpFGBRU0M2Y9`;
    expect(select([comment(1, stop + tail)]).question.status).toBe('available');
    expect(select([comment(1, stop + tail + '\n\n<!-- runner=69e9cfe8 -->')]).question.status).toBe('available');
    expect(select([comment(1, stop + tail, 'attacker')]).question.status).toBe('missing');
    expect(select([comment(1, stop + `Example:\n${token}`)]).question.status).toBe('missing');
    expect(select([comment(1, stop + `${token}\n${token}`)]).question.status).toBe('invalid');
  });
  it('validates stop variants and isolates unsupported or invalid records', () => {
    const confirm = { ...prompt, kind: 'confirm', action: 'amend_requeue', criterion: 'Use local policy' };
    const read = (payload: unknown) => select([comment(1, stop + block('question', payload))]).question.status;
    expect(read({ ...question, question: confirm })).toBe('available');
    expect(read({ ...question, decision_class: 'other' })).toBe('invalid');
    const option = { label: 'Policy', description: 'Local', action: 'amend_requeue' };
    for (const invalid of [
      { ...confirm, action: 'other' }, { ...confirm, criterion: '' }, { ...prompt, kind: 'choice', options: [] },
      { ...prompt, options: [option, { ...option, action: 'other' }] },
      { ...prompt, options: [option, { ...option, action: 'link' }] },
      { ...prompt, options: [option, { ...option, recommended: true }] },
    ]) expect(read({ ...question, question: invalid })).toBe('invalid');
    expect(select([first, comment(3, block('answer', { ...answer, action: 'other' }))]).answer.status).toBe('invalid');
    expect(select([first, comment(3, block('answer', answer, 2))]).answer.status).toBe('unsupported');
  });
});

it('keeps a denied draft and opens the created issue after opting out of Orbi', async () => {
  vi.useFakeTimers();
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo: 'Acme/app', status: 'available', problems: [] }], problems: [] });
  host.readIssues.mockRejectedValue(new Error('unavailable'));
  host.createIssue.mockResolvedValueOnce({ ok: false, reason: 'forbidden' }).mockResolvedValueOnce({ ok: true, issue: 77 });
  const { renderer, settle } = await renderIssues();
  const control = (accessibilityLabel: string) => renderer.root.findByProps({ accessibilityLabel }).props;
  const press = async (name: string) => { await act(async () => control(name).onPress()); await settle(); };
  await press('New issue');
  expect(control('Create').disabled).toBe(true);
  expect(control('Description').multiline).toBe(true);
  await act(async () => { control('Title').onChangeText('Fix login'); control('Description').onChangeText('Steps…'); });
  await press('Create');
  const draft = { deploymentId: 'demo', title: 'Fix login', body: 'Steps…' };
  expect(host.createIssue).toHaveBeenCalledWith({ ...draft, queue: true });
  expect(JSON.stringify(renderer.toJSON())).toContain("Couldn't create the issue: this GitHub account can't create issues in Acme/app.");
  expect(control('Title').value).toBe(draft.title); expect(control('Description').value).toBe(draft.body);
  await press('Start with Orbi'); await press('Create');
  expect(host.createIssue).toHaveBeenLastCalledWith({ ...draft, queue: false });
  expect(screenProps.openScreen).toHaveBeenLastCalledWith({ screenId: 'issues', params: { deploymentId: 'demo', issue: '77' } });
});

it('confirms model use, checks existing actions, and opens a queued draft without writing', async () => {
  vi.useFakeTimers();
  host.readCatalog.mockResolvedValue({ state: 'configured', entries: [{ id: 'demo', label: 'Demo', repo, status: 'available', problems: [] }], problems: [] });
  host.createIssue.mockClear(); host.relabel.mockClear();
  host.jobs.mockResolvedValue([]);
  host.suggest.mockResolvedValue({ jobId: 'job-1' });
  const { renderer, settle } = await renderIssues();
  const control = (accessibilityLabel: string) => renderer.root.findByProps({ accessibilityLabel }).props;
  const press = async (name: string) => { await act(async () => control(name).onPress()); await settle(); await settle(); };
  await press('Suggest');
  expect(JSON.stringify(renderer.toJSON())).toContain('Orbi reads the repository with your model. This uses model budget and takes a few minutes.');
  expect(host.suggest).not.toHaveBeenCalled();
  const job = { id: 'job-1', action: 'suggest', startedAt: new Date(Date.now() - 180000).toISOString() };
  host.jobs.mockResolvedValueOnce([{ ...job, state: 'running' }]).mockResolvedValue([{ ...job, state: 'succeeded' }]);
  await press('Get suggestions');
  expect(host.suggest).toHaveBeenCalledWith({ deploymentId: 'demo', count: 3 });
  expect(JSON.stringify(renderer.toJSON())).toContain('Reading the repository… 3 min');
  const existing = { kind: 'existing', issue: 12, title: 'Fix x', why: '…', code: '…', body: null };
  host.suggestions.mockResolvedValue({ observedAt: new Date().toISOString(), items: [
    { kind: 'new', issue: null, title: 'Add retry', why: 'Calls fail', code: 'src/a.ts:3', body: 'Steps…' }, existing, { ...existing, issue: 13 },
  ] });
  host.readIssue.mockImplementation(async ({ issue }) => ({ state: 'available', data: { actions: issue === 12 ? ['queue'] : ['unqueue'] } }));
  await act(async () => { await vi.advanceTimersByTimeAsync(5010); }); await settle(); await settle();
  expect(JSON.stringify(renderer.toJSON())).toContain('src/a.ts:3');
  expect(renderer.root.findAllByProps({ accessibilityLabel: 'Queue for Orbi' })).toHaveLength(1);
  await press('Open #12');
  expect(screenProps.openScreen).toHaveBeenLastCalledWith({ screenId: 'issues', params: { deploymentId: 'demo', issue: '12' } });
  await press('Create issue');
  expect(control('Title').value).toBe('Add retry'); expect(control('Description').value).toBe('Steps…');
  expect(control('Start with Orbi').accessibilityState.selected).toBe(true);
  expect(host.createIssue).not.toHaveBeenCalled(); expect(host.relabel).not.toHaveBeenCalled();
});
