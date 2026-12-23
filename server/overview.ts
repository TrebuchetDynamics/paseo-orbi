import type { Problem } from '../shared/common';
import { attentionRoles, type Overview } from '../shared/overview';
import type { ServiceInventory } from '../shared/services';
import type { ConfigRepository, ValidatedDeployment } from './config';
import type { ReportSelection } from '../shared/issues';
import { canRetry, type GitHubReader, type SearchItem } from './github';

type Repo = { deployment: ValidatedDeployment; counts: Overview['repos'][number] };
type Section = Overview['sections']['needsYou'];
const origin = ({ counts }: Repo) => ({ deploymentId: counts.deploymentId, repoLabel: counts.label });
function partial(section: Section, problem: Problem) {
  section.state = 'partial';
  if (!section.problems.some(p => p.source === problem.source && p.code === problem.code)) section.problems.push(problem);
}

// Group on just the roles used by this search. A custom queue label shouldn't
// split a deployment out of an otherwise identical attention or merge query.
function chunks(repos: Repo[], roles: readonly string[], closed: boolean, section: Section) {
  const groups = new Map<string, Repo[]>();
  for (const repo of repos) {
    const labels = roles.map(role => repo.deployment.labels[role]);
    const prefix = `is:issue is:${closed ? 'closed' : 'open'} label:"${labels.join('","')}"`;
    if (labels.some(label => !label) || `${prefix} repo:${repo.counts.repo}`.length > 256) {
      partial(section, { source: 'labels', code: 'config_mismatch' }); continue;
    }
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix)!.push(repo);
  }
  const result: { q: string; members: Map<string, Repo> }[] = [];
  for (const [prefix, group] of groups) {
    let chunk;
    for (const repo of group) {
      const qualifier = ` repo:${repo.counts.repo}`;
      if (!chunk || chunk.q.length + qualifier.length > 256) {
        chunk = { q: prefix, members: new Map<string, Repo>() }; result.push(chunk);
      }
      chunk.q += qualifier;
      chunk.members.set(`https://api.github.com/repos/${repo.counts.repo.toLowerCase()}`, repo);
    }
  }
  return result;
}

export class OverviewReader {
  private cached?: { at: number; value: Overview };
  private pending?: Promise<Overview>;
  constructor(private readonly config: ConfigRepository, private readonly github: GitHubReader) {}

  invalidate() { this.cached = this.pending = undefined; }
  async read(manual = false) {
    if (this.pending) return this.pending;
    if (!manual && this.cached && this.config.ports.clock().getTime() - this.cached.at < 60000) return this.cached.value;
    const flight = this.refresh(manual);
    this.pending = flight;
    try {
      const value = await flight;
      if (this.pending === flight) this.cached = { value, at: this.config.ports.clock().getTime() };
      return value;
    } finally { if (this.pending === flight) this.pending = undefined; }
  }

  private async refresh(manual: boolean) {
    const inventory = await this.config.services(manual);
    const repos: Repo[] = this.config.catalog().entries.filter(e => e.status === 'available').map(({ id, label, repo }) => ({
      deployment: this.config.resolve(id), counts: { deploymentId: id, label, repo, needsYou: 0, running: 0, queued: 0 },
    }));
    const section = (): Section => ({ state: 'available', observedAt: this.config.ports.clock().toISOString(), problems: [] });
    const sections = { needsYou: section(), merged: section(), queued: section(), running: section() };
    const result: Overview = { sections, repos: repos.map(r => r.counts), needsYou: [], merged: [], running: [] };
    await Promise.all([this.running(inventory, repos, result), this.search(repos, result)]);
    return result;
  }

  private async search(repos: Repo[], result: Overview) {
    const candidates: { repo: Repo; item: SearchItem; role: typeof attentionRoles[number] }[] = [];
    for (const kind of ['needsYou', 'merged', 'queued'] as const) {
      const section = result.sections[kind];
      const roles = kind === 'needsYou' ? attentionRoles : [kind === 'queued' ? 'queue' : 'merged'];
      let succeeded = false;
      for (const { q, members } of chunks(repos, roles, kind === 'merged', section)) {
        const { data, problem } = await this.github.search(q, kind === 'merged' ? 10 : 100);
        if (!data) { partial(section, problem); continue; }
        succeeded = true;
        const truncated = kind !== 'merged' && data.total_count > 100;
        if (data.incomplete_results || truncated) partial(section, { source: 'github', code: 'incomplete' });
        for (const item of data.items) {
          const repo = members.get(item.repository_url.toLowerCase());
          if (!repo || item.pull_request) { partial(section, { source: 'github', code: 'invalid_response' }); continue; }
          if (kind === 'queued') repo.counts.queued = Number(repo.counts.queued) + 1;
          else if (kind === 'merged') {
            if (item.closed_at) result.merged.push({ ...origin(repo), number: item.number, title: item.title, closedAt: item.closed_at });
            else partial(section, { source: 'github', code: 'invalid_response' });
          } else {
            const role = attentionRoles.find(role => item.labels.some(l => l.name === repo.deployment.labels[role]));
            if (role) candidates.push({ repo, item, role });
          }
        }
        if (kind === 'queued' && truncated) for (const { counts } of members.values()) counts.queued = `${counts.queued}+`;
      }
      if (repos.length && !succeeded) section.state = 'unavailable';
    }
    result.merged = result.merged.sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt)).slice(0, 10);
    candidates.sort((a, b) => Date.parse(b.item.updated_at) - Date.parse(a.item.updated_at));
    // Two at a time leaves child-process slots free for service reads.
    const reads: ReportSelection[] = [];
    const queue = candidates.entries();
    await Promise.all([1, 2].map(async () => {
      for (const [index, { repo, item }] of queue) reads[index] = await this.github.readIssueReports(repo.deployment.id, item.number, item.updated_at);
    }));
    for (const [index, { repo, item, role }] of candidates.entries()) {
      const { number, title, updated_at: updatedAt } = item;
      const reports = reads[index];
      if (!reports.complete) for (const problem of reports.problems) partial(result.sections.needsYou, problem);
      const current = reports.complete ? reports : null;
      const failure = current?.failure.status === 'available' ? current.failure.data : undefined;
      const question = current?.question.status === 'available' ? current.question.data : undefined;
      if (role === 'awaiting_merge' && !failure && !question) continue;
      const state = current?.baseCi.status === 'available' ? current.baseCi.data.state : null;
      const recovering = failure?.reason_code === 'base_ci_red' && (state === 'waiting' || state === 'resuming');
      result.needsYou.push({ ...origin(repo), number, title, updatedAt, url: `https://github.com/${repo.counts.repo}/issues/${number}`,
        class: recovering ? 'recovering' : 'needs_you', answered: current?.answer.status === 'available' && current.answer.data.q === question?.id,
        retryable: failure?.retry_safe === true && canRetry(item, repo.deployment.labels, current),
        reason: { labelRole: role, question, failure: failure && { reason_code: failure.reason_code, action_code: failure.action_code, retry_safe: failure.retry_safe } } });
      repo.counts.needsYou++;
    }
  }

  private async running(inventory: ServiceInventory, repos: Repo[], result: Overview) {
    const section = result.sections.running;
    if (inventory.observedAt) section.observedAt = inventory.observedAt;
    if (inventory.state !== 'complete') {
      partial(section, { source: 'systemd', code: 'incomplete' });
      if (inventory.state !== 'partial') section.state = 'unavailable';
    }
    for (const repo of repos) {
      const group = inventory.groups.find(g => g.association === 'matched' && g.deploymentId === repo.deployment.id);
      const workers = group?.units.filter(unit => !unit.auxiliary && unit.kind === 'service' && unit.runtime?.activeState === 'active');
      if (!workers?.length) continue;
      const status = await this.config.ports.status.read(repo.deployment.id);
      const data = status.state === 'available' ? status.data : null;
      if (!data) {
        for (const problem of status.problems) partial(section, problem);
        for (const worker of workers) {
          const slot = worker.id.match(/@([1-9]\d*)\.service$/)?.[1];
          if (slot) { result.running.push({ ...origin(repo), slot: Number(slot) }); repo.counts.running++; }
        }
        continue;
      }
      for (const slot of data.slots) {
        if (!slot.held || (slot.repo && slot.repo !== repo.counts.repo)) continue;
        const issue = data.active.find(i => i.number === slot.issue) ?? (data.confirmed?.number === slot.issue ? data.confirmed : null);
        result.running.push({ ...origin(repo), slot: slot.slot, ...(issue && { issue: { number: issue.number, title: issue.title } }) });
        repo.counts.running++;
      }
    }
  }
}
