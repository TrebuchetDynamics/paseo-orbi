import { z } from 'zod';
import type { Observation, Problem } from '../shared/common';
import { Explanation, issuesCreate, type CreateIssueResult, issuesAnswer, type AnswerRequest, type AnswerResult, classifyIssue, lifecycleBadge, labelColor, issueBrowseStates, validIssueLabel, type CompleteCollection, type RelabelAction, type RelabelResult, type IssueSummary, type IssuePage, type IssueDetail, type IssueBrowseState, type ReportSelection } from '../shared/issues';
import type { ConfigRepository } from './config';
import { effectiveConfig } from './fleet';
import { GithubAccountError, LabelError, ReadError, type ReadPorts, type ProcessOperation } from './read-ports';
import { githubLogin } from './github-account';
import { Comment, selectReports, trustedComments } from './reports';

const positive = z.number().int().positive();
const RawIssue = z.object({ body: z.string().nullish(), number: positive, title: z.string().max(1024), state: z.enum(['open', 'closed']), updated_at: z.iso.datetime(), labels: z.array(z.object({ name: z.string().max(100), color: z.string().max(20).optional() })), pull_request: z.unknown().optional() });
const SearchResult = z.object({ total_count: z.number().int().nonnegative(), incomplete_results: z.boolean(),
  items: z.array(RawIssue.extend({ repository_url: z.string(), closed_at: z.iso.datetime().nullish() })).max(100) });
export type SearchItem = z.infer<typeof SearchResult>['items'][number];
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const Pull = z.object({ number: positive, html_url: z.string(), merged_at: z.iso.datetime().nullable(), state: z.enum(['open', 'closed']), head: z.object({ sha }), base: z.object({ repo: z.object({ full_name: z.string() }) }) });
const Check = z.object({ head_sha: sha.optional(), html_url: z.string().nullable().optional(), id: positive, name: z.string().max(1024), status: z.enum(['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending']), conclusion: z.enum(['success', 'failure', 'neutral', 'notice', 'cancelled', 'skipped', 'timed_out', 'action_required', 'stale', 'startup_failure']).nullable() });
export type PullRequestEvidence = { number: number; url: string; head: string; state: 'open' | 'closed'; mergedAt: string | null; checks: CompleteCollection<z.infer<typeof Check>> };
class GitHubError extends Error { constructor(readonly code: Problem['code']) { super(code); } }
const problem = (code: Problem['code']): Problem => ({ source: 'github', code });
type Port = Pick<ReadPorts, 'process' | 'clock'> & Partial<Pick<ReadPorts, 'search' | 'orbi' | 'changeLabel' | 'changeState' | 'postAnswer' | 'createIssue'>>;
type CacheValue = { at: number; value: unknown };

const acceptanceMarker = '<!-- orbi:acceptance:v1 -->';
function ticketFor(raw: z.infer<typeof RawIssue>, labels: Readonly<Record<string, string>>, reports: ReportSelection): IssueDetail['ticket'] {
  if (!reports.complete || raw.state !== 'open') return;
  const { proposal, failure, baseCi } = reports;
  const has = (role: string) => raw.labels.some(label => label.name === labels?.[role]);
  if (has('needs_detail') && proposal && (proposal.command === 'split' || !raw.body?.includes(acceptanceMarker))) return proposal;
  if (has('blocked') && failure.status === 'available' && failure.data.reason_code === 'base_ci_red'
    && baseCi.status === 'available' && baseCi.data.state === 'waiting') {
    const { commentId, updatedAt } = failure.attribution;
    return { command: 'fix_base', lines: baseCi.data.failing_checks, commentId, updatedAt };
  }
}

const excludesQueue = ['in_progress', 'pr_opened', 'fix_needed', 'awaiting_merge', 'merged', 'needs_detail', 'human_review', 'blocked', 'epic'];
type Labels = Readonly<Record<string, string>>;
const hasRole = (raw: Pick<z.infer<typeof RawIssue>, 'labels'>, labels: Labels, role: string) => raw.labels.some(label => label.name === labels[role]);
const inMergeStage = (raw: Pick<z.infer<typeof RawIssue>, 'labels'>, labels: Labels) => ['pr_opened', 'fix_needed', 'awaiting_merge'].some(role => hasRole(raw, labels, role));
export const canRetry = (raw: Pick<z.infer<typeof RawIssue>, 'labels'>, labels: Labels, reports?: ReportSelection | null) =>
  !inMergeStage(raw, labels) && hasRole(raw, labels, 'blocked') && !!reports?.complete && (reports.question.status === 'missing' || reports.answer.status === 'available');
function availableActions(raw: z.infer<typeof RawIssue>, labels: Readonly<Record<string, string>>, reports?: ReportSelection, explanation?: Explanation | null): RelabelAction[] {
  const has = (role: string) => hasRole(raw, labels, role);
  const actions: RelabelAction[] = [];
  if (raw.state === 'closed') return ['reopen'];
  const mergeStage = inMergeStage(raw, labels);
  if (has('dispatch')) actions.push('unqueue');
  else if (!excludesQueue.some(has)) actions.push('queue');
  if (canRetry(raw, labels, reports)) actions.push('retry');
  const reasons = explanation?.resume?.reasons.map(reason => reason.code);
  const live = reasons?.includes('held_by_live_runner');
  if (has('in_progress') && reasons) {
    if (live) actions.push('stop');
    else if (!reasons.includes('other_executor_live')) actions.push('drop');
  }
  if (mergeStage && labels.blocked) actions.push(has('blocked') ? 'release' : 'hold');
  if (has('human_review')) actions.push('unapprove');
  else if (labels.human_review && reasons?.includes('scene_human_review_wait')) actions.push('approve');
  if (labels.priority && !has('epic')) actions.push(has('priority') ? 'unpriority' : 'priority');
  if (explanation && !live) actions.push('close');
  return actions;
}

export class GitHubReader {
  // Orbi has no receipt marker. Remember only the stage at which we posted.
  private answering = new Set<string>();
  private answerStages = new Map<string, string>();
  private blockedUntil = 0;
  private searchBlockedUntil = 0;
  private cache = new Map<string, CacheValue>();
  private pending = new Map<string, Promise<unknown>>();
  private complete = new Map<string, unknown>();
  constructor(private readonly repository: Pick<ConfigRepository, 'resolve'>, private readonly ports: Port) {}
  private now() { return this.ports.clock().getTime(); }
  private stamp() { return this.ports.clock().toISOString(); }
  private remember<T>(map: Map<string, T>, key: string, value: T) {
    map.delete(key); map.set(key, value);
    if (map.size > 128) map.delete(map.keys().next().value!);
  }
  private async coalesce<T>(key: string, read: () => Promise<T>, ttl: (value: T) => number = () => 30000): Promise<T> {
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < ttl(cached.value as T)) return structuredClone(cached.value) as T;
    const existing = this.pending.get(key);
    if (existing) return structuredClone(await existing) as T;
    const promise = read(); this.pending.set(key, promise);
    try {
      const value = await promise;
      if (this.pending.get(key) === promise) this.remember(this.cache, key, { at: this.now(), value });
      return structuredClone(value);
    } finally { if (this.pending.get(key) === promise) this.pending.delete(key); }
  }
  private async request(id: string, operation: ProcessOperation, remainingMs = 10000): Promise<unknown> {
    this.repository.resolve(id);
    if (this.now() < this.blockedUntil) throw new GitHubError('rate_limited');
    let text: string;
    try { text = await this.ports.process(id, operation, Math.min(10000, remainingMs)); }
    catch (error) { throw new GitHubError(error instanceof ReadError ? error.code : 'network_failed'); }
    return this.parseResponse(text, false);
  }
  async search(q: string, perPage: 10 | 20 | 100) {
    if (this.now() < this.searchBlockedUntil) return { problem: problem('rate_limited') };
    try {
      const text = await this.ports.search!(q, perPage);
      const data = SearchResult.parse(this.parseResponse(text, true));
      return { data };
    } catch (error) {
      return { problem: problem(error instanceof ReadError ? error.code : this.code(error)) };
    }
  }
  private parseResponse(text: string, search: boolean): unknown {
    const match = text.match(/^HTTP\/[^ ]+ (\d{3})[^\r\n]*\r?\n([\s\S]*?)\r?\n\r?\n([\s\S]*)$/);
    if (!match) throw new GitHubError('invalid_response');
    const status = Number(match[1]);
    const headers = new Map(match[2].split(/\r?\n/).flatMap(line => {
      const separator = line.indexOf(':'); return separator < 1 ? [] : [[line.slice(0, separator).toLowerCase(), line.slice(separator + 1).trim()] as [string, string]];
    }));
    if (status === 403 || status === 429) {
      const retry = headers.get('retry-after');
      const quotaExhausted = headers.get('x-ratelimit-remaining') === '0';
      const reset = status === 429 || quotaExhausted ? headers.get('x-ratelimit-reset') : undefined;
      const retryAt = retry ? /^\d+$/.test(retry) ? this.now() + Number(retry) * 1000 : Date.parse(retry) : NaN;
      const resetAt = reset && /^\d+$/.test(reset) ? Number(reset) * 1000 : NaN;
      const gate = Number.isFinite(retryAt) && retryAt > this.now() ? retryAt : Number.isFinite(resetAt) && resetAt > this.now() ? resetAt : this.now() + 60000;
      if (search) {
        this.searchBlockedUntil = Math.max(this.searchBlockedUntil, gate, this.now() + 60000);
        if (/rate limit/i.test(match[3])) throw new GitHubError('rate_limited');
      } else this.blockedUntil = Math.max(this.blockedUntil, gate);
      throw new GitHubError(status === 429 || retry || quotaExhausted ? 'rate_limited' : 'auth_denied');
    }
    if (status === 401) throw new GitHubError('auth_denied');
    if (status === 404) throw new GitHubError('not_found');
    if (status < 200 || status >= 300) throw new GitHubError('network_failed');
    try { return JSON.parse(match[3]); } catch { throw new GitHubError('invalid_response'); }
  }
  private code(error: unknown): Problem['code'] { return error instanceof GitHubError ? error.code : 'invalid_response'; }
  private summary(repo: string, raw: z.infer<typeof RawIssue>, roles?: Map<string, string>): IssueSummary {
    const labels = raw.labels.map(label => label.name);
    const labelDetails = raw.labels.map(label => ({ name: label.name, color: labelColor(label.color), role: roles?.get(label.name) }));
    // Keep literal names for display, but classify configured aliases with the same precedence.
    const stages = labelDetails.map(({ role, name }) => lifecycleBadge(role) ?? name);
    return { number: raw.number, title: raw.title, url: `https://github.com/${repo}/issues/${raw.number}`, githubState: raw.state, updatedAt: raw.updated_at, labels, labelDetails, ...classifyIssue(raw.state, stages) };
  }
  private async collect<T>(id: string, key: string, operation: (page: number) => ProcessOperation, parse: (value: unknown) => { records: T[]; count: number }, identity?: (record: T) => number): Promise<CompleteCollection<T>> {
    const start = this.now(), records: T[] = [], seen = new Set<number>();
    let failure: Problem['code'] = 'incomplete';
    try {
      for (let page = 1; page <= 10; page++) {
        if (this.now() - start >= 60000) throw new GitHubError('deadline');
        const result = parse(await this.request(id, operation(page), Math.max(1, 60000 - (this.now() - start))));
        if (this.now() - start >= 60000) throw new GitHubError('deadline');
        if (result.count > 100) throw new GitHubError('invalid_response');
        records.push(...result.records);
        if (identity) {
          // A live page-number scan can return the same item on two pages, and that
          // same shift leaves another item out. Such a scan is not complete membership.
          const numbers = result.records.map(identity);
          if (numbers.some(number => seen.has(number))) throw new GitHubError('incomplete');
          for (const number of numbers) seen.add(number);
        }
        if (result.count < 100) {
          const collection = { complete: true, observedAt: this.stamp(), records, problems: [] };
          this.remember(this.complete, key, collection); return collection;
        }
      }
    } catch (error) { failure = this.now() - start >= 60000 ? 'deadline' : this.code(error); }
    const previous = this.complete.get(key) as CompleteCollection<T> | undefined;
    return { complete: false, observedAt: previous?.observedAt ?? this.stamp(), records: previous?.records ?? [], problems: [problem(failure)] };
  }
  async listIssueScope(id: string): Promise<CompleteCollection<IssueSummary>> {
    const { repo } = this.repository.resolve(id), key = `${id}:${repo}:scope`;
    // Creation order cannot be moved by the label/comment updates Orbi performs
    // during the scan; a repeated issue number is reported as incomplete instead.
    return this.coalesce(key, () => this.collect(id, key, page => ({ kind: 'gh-api-get', resource: 'issues', state: 'open', order: 'created_asc', page }), value => {
      const raw = z.array(RawIssue).parse(value);
      return { count: raw.length, records: raw.filter(r => !r.pull_request).map(r => this.summary(repo, r)) };
    }, record => record.number));
  }
  private listRecords(repo: string, labels: Readonly<Record<string, string>>, items: z.infer<typeof RawIssue>[]) {
    const roles = new Map(Object.entries(labels ?? {}).map(([role, name]) => [name, role]));
    return items.filter(item => !item.pull_request).map(item => this.summary(repo, item, roles));
  }
  async searchIssues(id: string, text: string): Promise<Observation<IssuePage>> {
    const { repo, labels } = this.repository.resolve(id);
    const title = text.replace(/[":]/g, '').trim().slice(0, 100);
    const { data, problem: failure } = await this.search(`repo:${repo} is:issue in:title "${title}"`, 20);
    const observedAt = this.stamp();
    if (!data) return { state: 'unavailable', data: null, observedAt, lastSuccessfulAt: null, problems: [failure] };
    const repositoryUrl = `https://api.github.com/repos/${repo.toLowerCase()}`;
    const records = this.listRecords(repo, labels, data.items.filter(item => item.repository_url.toLowerCase() === repositoryUrl).slice(0, 20));
    return { state: data.incomplete_results ? 'partial' : 'available', observedAt, lastSuccessfulAt: observedAt,
      problems: data.incomplete_results ? [problem('incomplete')] : [],
      data: { repo, page: 1, state: 'all', label: null, records, hasNextPage: false, dependencyStatus: 'unknown' } };
  }
  async listIssues(id: string, page: number, state: IssueBrowseState = 'open', label: string | null = null): Promise<Observation<IssuePage>> {
    const { repo, labels } = this.repository.resolve(id);
    if (!Number.isInteger(page) || page < 1 || page > 10) throw new ReadError('unsafe_path');
    // Browser input is bounded here as well as in the typed RPC: an unsupported
    // state or an inexact label never reaches the process port.
    if (!issueBrowseStates.includes(state)) throw new ReadError('unsafe_path');
    if (label !== null && !validIssueLabel(label)) throw new ReadError('unsafe_path');
    // Cache and observation identity include repository, state, label and page, so
    // a filtered page can never be served as another filter's result.
    const key = `${id}:${repo}:issues:${state}:${label ?? ''}:${page}`;
    return this.coalesce(key, async () => {
      try {
        const operation = { kind: 'gh-api-get' as const, resource: 'issues' as const, state, ...(label === null ? {} : { label }), order: 'updated_desc' as const, page };
        const raw = z.array(RawIssue).max(100).parse(await this.request(id, operation));
        const data: IssuePage = { repo, page, hasNextPage: raw.length === 100, records: this.listRecords(repo, labels, raw), dependencyStatus: 'unknown', state, label };
        const now = this.stamp();
        const observation: Observation<IssuePage> = { state: 'available', data, observedAt: now, lastSuccessfulAt: now, problems: [] };
        this.remember(this.complete, key, observation); return observation;
      } catch (error) {
        const previous = this.complete.get(key) as Observation<IssuePage> | undefined;
        return { state: previous ? 'stale' : 'unavailable', data: previous?.data ?? null, observedAt: this.stamp(), lastSuccessfulAt: previous?.lastSuccessfulAt ?? null, problems: [problem(this.code(error))] };
      }
    });
  }
  private comments(id: string, key: string, issue: number) {
    return this.collect(id, `${key}:comments`, page => ({ kind: 'gh-api-get', resource: 'comments', issue, page }), value => {
      const records = z.array(Comment).parse(value); return { records, count: records.length };
    }, comment => comment.id);
  }
  // Mutations bypass the observation cache, both for authorization and for receipts.
  async ticketSnapshot(id: string, issue: number) {
    const { repo, trustedPublisherLogins, labels } = this.repository.resolve(id);
    const prefix = `${id}:${repo}:${trustedPublisherLogins.join(',')}`;
    const previous = this.cache.get(`${prefix}:issue:${issue}`)?.value as Observation<IssueDetail> | undefined;
    this.invalidate(id, repo, issue);
    const raw = await this.readIssue(id, issue);
    const comments = await this.comments(id, `${prefix}:reports:${issue}`, issue);
    const reports = selectReports(repo, issue, comments.records, trustedPublisherLogins, comments.complete);
    const ticket = ticketFor(raw, labels, reports);
    return { ticket, changed: previous && JSON.stringify(previous.data?.ticket) !== JSON.stringify(ticket),
      body: raw.body ?? '', comments: comments.complete ? trustedComments(comments.records, trustedPublisherLogins) : [] };
  }
  async readIssueReports(id: string, issue: number, updatedAt?: string): Promise<ReportSelection> {
    // Search timestamps version successful results, not temporary failures. Keep
    // the reports suffix so answer invalidation drops every indexed version.
    const deployment = this.repository.resolve(id);
    const key = `${id}:${deployment.repo}:${deployment.trustedPublisherLogins.join(',')}:${updatedAt ? updatedAt + ':' : ''}reports:${issue}`;
    return this.coalesce(key, async () => {
      const comments = await this.comments(id, key, issue);
      if (comments.complete) {
        const result = selectReports(deployment.repo, issue, comments.records, deployment.trustedPublisherLogins, true);
        this.remember(this.complete, key, result); return result;
      }
      const previous = this.complete.get(key) as ReportSelection | undefined;
      const retained = previous ?? selectReports(deployment.repo, issue, [], deployment.trustedPublisherLogins, false);
      return { ...retained, complete: false, problems: comments.problems };
    }, updatedAt ? result => result.complete ? Infinity : 0 : undefined);
  }
  async readDependencies(id: string, issue: number): Promise<CompleteCollection<IssueSummary>> {
    const { repo } = this.repository.resolve(id), key = `${id}:${repo}:dependencies:${issue}`;
    return this.coalesce(key, () => this.collect(id, key, page => ({ kind: 'gh-api-get', resource: 'dependencies', issue, page }), value => {
      const raw = z.array(RawIssue.extend({ html_url: z.string() })).parse(value);
      if (raw.some(r => r.html_url !== `https://github.com/${repo}/issues/${r.number}`)) throw new GitHubError('invalid_response');
      return { count: raw.length, records: raw.filter(r => !r.pull_request).map(r => this.summary(repo, r)) };
    }));
  }
  async getPullRequestEvidence(id: string, prNumber: number): Promise<PullRequestEvidence> {
    const { repo } = this.repository.resolve(id), key = `${id}:${repo}:pr:${prNumber}`;
    return this.coalesce(key, async () => {
      const pr = Pull.parse(await this.request(id, { kind: 'gh-api-get', resource: 'pull', pr: prNumber, page: 1 }));
      const url = `https://github.com/${repo}/pull/${prNumber}`;
      if (pr.number !== prNumber || pr.base.repo.full_name !== repo || pr.html_url !== url) throw new GitHubError('invalid_response');
      const checks = await this.collect(id, `${key}:${pr.head.sha}:checks`, page => ({ kind: 'gh-api-get', resource: 'checks', sha: pr.head.sha, page }), value => {
        const parsed = z.object({ check_runs: z.array(Check) }).parse(value);
        const records = parsed.check_runs.map(check => {
          // Check URLs are evidence links, never request destinations.
          const prefix = `https://github.com/${repo}/`;
          const url = check.html_url;
          const safe = url?.startsWith(prefix) && /^(?:runs\/[0-9]+|actions\/runs\/[0-9]+(?:\/job\/[0-9]+)?)$/.test(url.slice(prefix.length));
          return { ...check, html_url: safe ? url : null };
        });
        return { count: records.length, records };
      });
      return { number: prNumber, url, state: pr.state, head: pr.head.sha, mergedAt: pr.merged_at, checks };
    });
  }
  private async workflow(id: string): Promise<Readonly<Record<string, string>>> {
    const { labels } = this.repository.resolve(id);
    let dispatch = labels.queue;
    if (this.ports.orbi) {
      // Only a missing override permits the role fallback. A failed config
      // read could otherwise silently queue under the wrong label.
      const setting = (await effectiveConfig(this.repository, this.ports.orbi, id)).keys.dispatch_label;
      if (setting && 'value' in setting && typeof setting.value === 'string' && setting.value) dispatch = setting.value;
    }
    if (!dispatch || !validIssueLabel(dispatch) || dispatch === '.' || dispatch === '..') throw new GitHubError('invalid_response');
    return { ...labels, dispatch };
  }
  private async readIssue(id: string, issue: number) {
    const raw = RawIssue.parse(await this.request(id, { kind: 'gh-api-get', resource: 'issue', issue, page: 1 }));
    if (raw.number !== issue || raw.pull_request) throw new GitHubError('invalid_response');
    return raw;
  }
  private invalidate(id: string, repo: string, issue: number) {
    const prefix = `${id}:${repo}:`;
    for (const map of [this.cache, this.pending, this.complete]) {
      for (const key of map.keys()) {
        if (!key.startsWith(prefix)) continue;
        const part = key.slice(prefix.length);
        if (part === 'scope' || part.startsWith('issues:') || part.endsWith(`:issue:${issue}`)
          || part.endsWith(`:reports:${issue}`) || part.endsWith(`:reports:${issue}:comments`) || part === `dependencies:${issue}`) map.delete(key);
      }
    }
  }
  async create(input: z.infer<typeof issuesCreate.input>): Promise<CreateIssueResult> {
    const parsed = issuesCreate.input.safeParse(input);
    if (!parsed.success || !this.ports.createIssue) return { ok: false, reason: 'failed' };
    const { deploymentId: id, title, body, queue } = parsed.data;
    if (this.now() < this.blockedUntil) return { ok: false, reason: 'rate_limited' };
    try {
      const { repo } = this.repository.resolve(id);
      const dispatch = queue ? (await this.workflow(id)).dispatch : undefined;
      if (this.now() < this.blockedUntil) return { ok: false, reason: 'rate_limited' };
      const response = await this.ports.createIssue(id, repo, title, body, dispatch);
      const issue = positive.parse(JSON.parse(response).number);
      this.invalidate(id, repo, issue);
      return { ok: true, issue };
    } catch (error) {
      if (error instanceof GithubAccountError && error.code === 'auth_denied') return { ok: false, reason: 'logged_out' };
      if (error instanceof LabelError) {
        if (error.reason === 'rate_limited') this.blockedUntil = Math.max(this.blockedUntil, this.now() + 60000);
        return { ok: false, reason: error.reason };
      }
      return { ok: false, reason: 'failed' };
    }
  }
  async answer(input: AnswerRequest): Promise<AnswerResult> {
    const parsed = issuesAnswer.input.safeParse(input);
    if (!parsed.success) return { ok: false, reason: 'failed' };
    const { deploymentId: id, issue, questionId, action, reason } = parsed.data;
    let repo: string | undefined;
    try {
      const deployment = this.repository.resolve(id);
      // Two clients can both finish the fresh read before either POST is visible.
      const key = `${deployment.repo}:${issue}`;
      if (this.answering.has(key)) return { ok: false, reason: 'failed' };
      this.answering.add(key);
      repo = deployment.repo;
      const by = await githubLogin();
      if (!by) return { ok: false, reason: 'logged_out' };
      const raw = await this.readIssue(id, issue);
      this.invalidate(id, repo, issue);
      const { complete, question, answer } = await this.readIssueReports(id, issue);
      if (!complete || !this.ports.postAnswer) return { ok: false, reason: 'failed' };
      const has = (role: string) => raw.labels.some(l => l.name === deployment.labels[role]);
      if (raw.state !== 'open' || question.status !== 'available' || question.data.id !== questionId
        || answer.status !== 'missing' || (action === 'cancel' && !has('blocked'))) return { ok: false, reason: 'stale' };
      const q = question.data;
      const value = action === 'decline' ? reason : action === 'cancel' ? true : parsed.data.value;
      if (!value) return { ok: false, reason: 'failed' };
      if (action === 'accept') {
        const valid = q.kind === 'confirm' ? value === true : q.kind === 'text' ? typeof value === 'string'
          : q.options.some(option => option.label === value);
        if (!valid) return { ok: false, reason: 'failed' };
      }
      const record = { q: q.id, action, value, by, ...(action === 'decline' && { reason }) };
      const json = JSON.stringify(record).replaceAll('>', '\\u003e');
      const label = action === 'cancel' ? 'Cancel delivery' : value === true ? 'Yes' : value;
      await this.ports.postAnswer(id, repo, issue, `<!-- orbi:answer:v1 ${json} -->\n\nAnswered from Paseo: ${label}`);
      const stage = ['blocked', 'needs_detail', 'human_review', 'pr_opened', 'fix_needed', 'awaiting_merge', 'in_progress', 'planning', 'paused', 'queue'].find(has);
      if (stage) this.remember(this.answerStages, `${id}:${repo}:${issue}:${question.attribution.commentId}`, deployment.labels[stage]);
      return { ok: true };
    } catch (error) {
      if (error instanceof LabelError && error.reason === 'rate_limited') this.blockedUntil = Math.max(this.blockedUntil, this.now() + 60000);
      return { ok: false, reason: 'failed' };
    } finally {
      if (repo) {
        this.answering.delete(`${repo}:${issue}`);
        this.invalidate(id, repo, issue);
      }
    }
  }
  async explain(deploymentId: string, issue: number, manualRefresh = false): Promise<Observation<Explanation>> {
    const repo = this.repository.resolve(deploymentId).repo;
    const reads = this.ports;
    if (!reads.orbi) throw new GitHubError('invalid_response');
    const result = await reads.orbi.run(deploymentId, { kind: 'explain', issue }, [3], { manualRefresh });
    const observedAt = reads.clock().toISOString();
    if (result.ok && result.data.repo === repo && (result.data.issue as { number?: unknown } | null)?.number === issue) {
      const parsed = Explanation.safeParse(result.data);
      if (parsed.success) return { state: 'available', observedAt, lastSuccessfulAt: observedAt, data: parsed.data, problems: [] };
    }
    return { state: 'unavailable', observedAt, lastSuccessfulAt: null, data: null,
      problems: [result.ok ? { source: 'orbi', code: 'invalid_response' } : result.problem] };
  }
  async relabel(id: string, issue: number, action: RelabelAction): Promise<RelabelResult> {
    let repo: string | undefined;
    let partial: 'blocked_removed' | 'in_progress_removed' | undefined;
    try {
      const deployment = this.repository.resolve(id);
      repo = deployment.repo;
      const labels = await this.workflow(id);
      const raw = await this.readIssue(id, issue);
      let reports: ReportSelection | undefined;
      if (action === 'retry') {
        if (!raw.labels.some(label => label.name === labels.blocked)) return { ok: false, reason: 'stale' };
        // A question can arrive after the detail screen was opened.
        this.invalidate(id, repo, issue);
        reports = await this.readIssueReports(id, issue);
        if (!reports.complete) throw new GitHubError(reports.problems[0]?.code ?? 'incomplete');
      }
      const explanation = ['stop', 'drop', 'approve', 'close'].includes(action) ? (await this.explain(id, issue)).data : null;
      if (!availableActions(raw, labels, reports, explanation).includes(action)) return { ok: false, reason: 'stale' };
      if (action === 'stop' || action === 'close' || action === 'reopen') {
        if (!this.ports.changeState) throw new GitHubError('network_failed');
        await this.ports.changeState(id, repo, issue, action);
        return { ok: true };
      }
      const write = (change: 'add' | 'remove', label: string) => {
        if (this.now() < this.blockedUntil) throw new GitHubError('rate_limited');
        if (!this.ports.changeLabel) throw new GitHubError('network_failed');
        return this.ports.changeLabel(id, deployment.repo, issue, change, label);
      };
      if (action === 'drop') {
        await write('remove', labels.in_progress);
        partial = 'in_progress_removed';
        if (raw.labels.some(label => label.name === labels.dispatch)) await write('remove', labels.dispatch);
        return { ok: true };
      }
      const targets = {
        hold: labels.blocked, release: labels.blocked, approve: labels.human_review, unapprove: labels.human_review,
        priority: labels.priority, unpriority: labels.priority, queue: labels.dispatch, unqueue: labels.dispatch, retry: labels.dispatch,
      };
      let target = targets[action];
      if (action === 'retry') {
        // Resolve the destination before the first destructive step.
        const pulls = z.array(z.object({ number: positive })).parse(await this.request(id, { kind: 'gh-api-get', resource: 'orbi-pulls', issue, page: 1 }));
        if (pulls.length) target = labels.fix_needed;
        if (!target || !validIssueLabel(target)) throw new GitHubError('invalid_response');
        await write('remove', labels.blocked);
        partial = 'blocked_removed';
      }
      await write(['unqueue', 'release', 'unapprove', 'unpriority'].includes(action) ? 'remove' : 'add', target);
      return { ok: true };
    } catch (error) {
      if (error instanceof LabelError && error.reason === 'rate_limited') this.blockedUntil = Math.max(this.blockedUntil, this.now() + 60000);
      if (partial) return { ok: false, reason: 'failed', partial };
      if (error instanceof LabelError) return { ok: false, reason: error.reason };
      const code = this.code(error);
      return { ok: false, reason: code === 'auth_denied' ? 'forbidden' : code === 'rate_limited' ? code : 'failed' };
    } finally { if (repo) this.invalidate(id, repo, issue); }
  }
  async getIssue(id: string, issue: number): Promise<Observation<IssueDetail>> {
    const { repo, trustedPublisherLogins, labels } = this.repository.resolve(id), key = `${id}:${repo}:${trustedPublisherLogins.join(',')}:issue:${issue}`;
    return this.coalesce(key, async () => {
      try {
        // Start alongside the detail screen's issues.explain so Orbi can share the in-flight read.
        const [raw, explanation] = await Promise.all([
          this.readIssue(id, issue), this.explain(id, issue).catch(() => null),
        ]);
        const reports = await this.readIssueReports(id, issue);
        const dependencies = await this.readDependencies(id, issue);
        const problems = [...dependencies.problems, ...reports.problems];
        let verified = false;
        if (reports.prIdentity.status === 'available') {
          try { verified = (await this.getPullRequestEvidence(id, reports.prIdentity.number)).mergedAt !== null; }
          catch (error) {
            problems.push(problem(this.code(error)));
            // A failed refresh is not evidence that an already confirmed merge
            // disappeared. Retain it only for the very same associated run/PR;
            // a new, missing or conflicting identity cannot borrow that fact.
            const previous = this.complete.get(key) as Observation<IssueDetail> | undefined;
            const identity = previous?.data?.reports.prIdentity;
            verified = previous?.data?.mergeEvidence === 'verified' && identity?.status === 'available'
              && identity.url === reports.prIdentity.url && identity.runId === reports.prIdentity.runId;
          }
        }
        const summary = this.summary(repo, raw);
        const workflow = await this.workflow(id).catch(() => null);
        const stageKey = `${id}:${repo}:${issue}:${reports.question.attribution?.commentId}`;
        const stage = this.answerStages.get(stageKey);
        if (stage && !summary.labels.includes(stage)) this.answerStages.delete(stageKey);
        const data: IssueDetail = {
          ticket: ticketFor(raw, labels, reports),
          canCancel: summary.labels.includes(labels?.blocked),
          answerPending: !!stage && summary.labels.includes(stage) && reports.answer.status === 'available',
          actions: workflow ? availableActions(raw, workflow, reports, explanation?.data) : [], issue: { ...summary, ...classifyIssue(raw.state, summary.labels, verified) }, reports, dependencies,
          mergeEvidence: verified ? 'verified' : summary.labels.includes('ai-merged') || reports.mergedReceipt.status === 'available' ? 'reported' : 'unknown' };
        const now = this.stamp();
        if (problems.length) {
          const previous = this.complete.get(key) as Observation<IssueDetail> | undefined;
          if (previous) return { ...previous, data, state: 'stale', observedAt: now, problems };
          return { state: 'partial', data, observedAt: now, lastSuccessfulAt: null, problems };
        }
        const observation: Observation<IssueDetail> = { state: 'available', data, observedAt: now, lastSuccessfulAt: now, problems: [] };
        this.remember(this.complete, key, observation); return observation;
      } catch (error) {
        const previous = this.complete.get(key) as Observation<IssueDetail> | undefined;
        return { state: previous ? 'stale' : 'unavailable', data: previous?.data ?? null, observedAt: this.stamp(), lastSuccessfulAt: previous?.lastSuccessfulAt ?? null, problems: [problem(this.code(error))] };
      }
    });
  }
}

// Server-only helper: callers share the installation's reader/cache and exact-repo boundary.
export function getPullRequestEvidence(deploymentId: string, prNumber: number, reader: GitHubReader) {
  return reader.getPullRequestEvidence(deploymentId, prNumber);
}
