import type { Observation, Problem } from '../shared/common';
import { DeploymentStatus } from '../shared/status';
import type { ConfigRepository } from './config';
import type { OrbiCli } from './orbi-cli';

// Keep the flight through validation and cache publication, even if a board
// request stops waiting before the CLI child finishes.
export class StatusReader {
  private readonly pending = new Map<string, Promise<Observation<DeploymentStatus>>>();
  private readonly cache = new Map<string, Observation<DeploymentStatus>>();
  constructor(private readonly repository: ConfigRepository, private readonly cli: OrbiCli, private readonly clock: () => Date) {}

  recentSuccess(id: string, repo: string, at: Date) {
    const cached = this.cache.get(`${id}:${repo}`);
    return cached?.lastSuccessfulAt && at.getTime() - Date.parse(cached.lastSuccessfulAt) <= 120_000 ? cached.data : null;
  }

  async read(id: string): Promise<Observation<DeploymentStatus>> {
    const { repo } = this.repository.resolve(id);
    const key = `${id}:${repo}`;
    const previous = this.cache.get(key);
    if (previous && this.clock().getTime() - Date.parse(previous.observedAt) < 30000) return previous;
    let flight = this.pending.get(key);
    if (!flight) {
      flight = this.refresh(id, repo, previous).finally(() => this.pending.delete(key));
      this.pending.set(key, flight);
    }
    return flight;
  }

  private async refresh(id: string, repo: string, previous?: Observation<DeploymentStatus>) {
    const result = await this.cli.run(id, { kind: 'status' }, [1]);
    const observedAt = this.clock().toISOString();
    const problems: Problem[] = [];
    let data: DeploymentStatus | null = null;
    if (result.ok) {
      const { capacity, slots, repositories } = result.data;
      const matches = Array.isArray(repositories) ? repositories.filter(row => row?.repo === repo) : [];
      const parsed = DeploymentStatus.safeParse(matches.length === 1 ? { ...matches[0], capacity, slots } : null);
      if (parsed.success) data = parsed.data;
      else problems.push({ source: 'orbi', code: 'invalid_response' });
    } else problems.push(result.problem);
    const observation: Observation<DeploymentStatus> = {
      state: data ? 'available' : previous?.data ? 'stale' : 'unavailable', observedAt,
      lastSuccessfulAt: data ? observedAt : previous?.lastSuccessfulAt ?? null,
      data: data ?? previous?.data ?? null, problems,
    };
    this.cache.set(`${id}:${repo}`, observation);
    return observation;
  }
}
