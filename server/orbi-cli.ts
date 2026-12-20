import { resolve } from 'node:path';
import type { Problem } from '../shared/common';
import type { ConfigRepository, ValidatedDeployment } from './config';

type Command = { kind: 'status'; issue?: number } | { kind: 'explain'; issue: number } | { kind: 'config'; issue?: never };
type Result = { ok: true; data: Record<string, unknown> & { version: number } } | { ok: false; problem: Problem };
const failure = (code: Problem['code']): Result => ({ ok: false, problem: { source: 'orbi', code } });

function argv({ kind, issue }: Command): string[] | null {
  if (issue === undefined) {
    if (kind === 'status') return ['status', '--json'];
    if (kind === 'config') return ['config', '--json'];
    return null;
  }
  if (!Number.isSafeInteger(issue) || issue < 1) return null;
  if (kind === 'status') return ['status', '--json', '--issue', String(issue)];
  if (kind === 'explain') return ['explain', String(issue), '--json'];
  return null;
}

export function orbiFailure(stderr: string) {
  const line = stderr.match(/^\w+_failed\b.*?\breason=(.*)$/m);
  if (!line) return null;
  return /\brate[ _-]?limit/i.test(line[1]) ? 'rate_limited' : 'process_failed';
}

export class OrbiCli {
  private readonly pending = new Map<string, Promise<Result>>();
  private readonly pausedUntil = new Map<string, number>();
  constructor(private readonly repository: ConfigRepository,
    private readonly execute: (binary: string, args: string[], deployment: ValidatedDeployment, priority: boolean) => Promise<string | Problem>) {}

  async run(id: string, command: Command, versions: readonly number[], { manualRefresh = false } = {}): Promise<Result> {
    const deployment = this.repository.resolve(id);
    const args = argv(command);
    if (!args) return failure('invalid_response');
    if (manualRefresh) this.pausedUntil.delete(id);
    if (Date.now() < (this.pausedUntil.get(id) ?? 0)) return failure('rate_limited');
    const key = `${id}:${deployment.repo}:${args.join(' ')}`;
    let flight = this.pending.get(key);
    if (!flight) {
      flight = this.read(deployment, args, manualRefresh).finally(() => this.pending.delete(key));
      this.pending.set(key, flight);
    }
    // Callers can share a child without sharing their version policy.
    const result = await flight;
    return result.ok && !versions.includes(result.data.version) ? failure('unsupported_version') : result;
  }

  private async read(deployment: ValidatedDeployment, args: string[], priority: boolean): Promise<Result> {
    const binary = deployment.orbiCli ?? resolve(deployment.deployHome, '.orbi/bin/orbi');
    const text = await this.execute(binary, args, deployment, priority);
    if (typeof text !== 'string') {
      if (text.code === 'rate_limited') this.pausedUntil.set(deployment.id, Date.now() + 60_000);
      return { ok: false, problem: text };
    }
    try {
      const data = JSON.parse(text);
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Number.isInteger(data.version)) return failure('invalid_response');
      return { ok: true, data };
    } catch { return failure('invalid_response'); }
  }
}

// Config v1 reports policy diagnostics with a document even on exits 1 and 3.
export function policyExit(code: number | null, text: string): boolean {
  if (code !== 1 && code !== 3) return false;
  try {
    const { version, repositories } = JSON.parse(text);
    const state = code === 3 ? 'invalid' : 'read_failed';
    return version === 1 && Array.isArray(repositories) && repositories.some(row => row?.policy?.state === state);
  } catch { return false; }
}
