import { attentionLabels, reportLimit, type AttentionList } from '../shared/attention';
import type { ConfigRepository, ValidatedDeployment } from './config';
import type { GitHubReader } from './github';

export class AttentionReader {
  private readonly cache = new WeakMap<ValidatedDeployment, { at: number; data: AttentionList }>();
  constructor(private readonly repository: Pick<ConfigRepository, 'resolve'>, private readonly github: Pick<GitHubReader, 'listIssueScope' | 'readIssueReports'>, private readonly clock: () => Date) {}

  async list({ deploymentId: id }: { deploymentId: string }): Promise<AttentionList> {
    const deployment = this.repository.resolve(id);
    const cached = this.cache.get(deployment);
    if (cached && this.clock().getTime() - cached.at < 30000) return cached.data;
    const scope = await this.github.listIssueScope(id);
    const candidates = scope.records.flatMap(issue => {
      const label = attentionLabels.find(label => issue.labels.includes(label));
      return label ? [{ issue, label }] : [];
    }).sort((a, b) => Date.parse(b.issue.updatedAt) - Date.parse(a.issue.updatedAt));
    const data: AttentionList = { records: [], complete: scope.complete, problems: [...scope.problems] };
    if (candidates.length > reportLimit) {
      data.complete = false;
      data.problems.push({ source: 'github', code: 'read_limit', limit: reportLimit });
    }
    for (const { issue: { number, title, url, updatedAt }, label } of candidates) {
      const reports = data.records.length < reportLimit ? await this.github.readIssueReports(id, number) : null;
      if (reports && !reports.complete) {
        data.complete = false;
        data.problems.push(...reports.problems);
      }
      // An incomplete comments read can retain an older stop. Never infer recovery from it.
      const current = reports?.complete ? reports : null;
      const failure = current?.failure.status === 'available' ? current.failure.data : null;
      const state = current?.baseCi.status === 'available' ? current.baseCi.data.state : null;
      const recovering = failure?.reason_code === 'base_ci_red' && (state === 'waiting' || state === 'resuming');
      data.records.push({ number, title, url, label, updatedAt, reportsRead: !!current, class: recovering ? 'recovering' : 'needs_you',
        failure: failure && { reason_code: failure.reason_code, action_code: failure.action_code, retry_safe: failure.retry_safe },
        question: current?.question.status === 'available' ? current.question.data : null, questionUrl: current?.questionUrl ?? null });
    }
    this.cache.set(deployment, { at: this.clock().getTime(), data });
    return data;
  }
}
