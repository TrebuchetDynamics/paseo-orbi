import { removeDeployment } from './remove-deployment';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { boundedFile, readBytes } from './read-ports';
import { prepare, checkout, selections } from './create-deployment';
import type { ConfigRepository } from './config';
import type { GitHubReader } from './github';
import { updateRow, health, candidates, repositoryName, suggestions, jobMinutes, type Job, type Request, type CommandRequest, type TicketCommand } from '../shared/jobs';
import { z } from 'zod';

export async function installedHelper() {
  try {
    const root = resolve(homedir(), '.claude/plugins');
    const manifest = JSON.parse((await readBytes(root, resolve(root, 'installed_plugins.json'))).toString());
    const path = manifest?.plugins?.['kit@kit']?.[0]?.installPath;
    if (typeof path !== 'string' || !isAbsolute(path)) return null;
    const script = resolve(path, 'skills/orbi/scripts/orbi_control.py');
    await boundedFile(path, script, true);
    return script;
  } catch { return null; }
}

const suggestionDocument = z.object({
  version: z.literal(1), repo: z.string(), base_sha: z.string().min(1), session_dir: z.string().min(1),
  suggestions: suggestions.shape.items,
});
type Action = 'start' | 'stop' | 'update' | 'slots' | 'model';
const statuses: Record<Action, NonNullable<Job['status']>[]> = {
  start: ['started', 'already-running'], stop: ['stopped'], update: ['updated', 'up_to_date', 'unchanged'], slots: ['applied'], model: ['applied'],
};
function receipt(action: Action, code: number | null, stdout: string): Pick<Job, 'status' | 'reason' | 'mutated'> {
  const failure = { status: null, reason: `exit_${code ?? 1}`, mutated: false };
  try {
    const doc = JSON.parse(stdout);
    if (doc.action !== (action === 'slots' || action === 'model' ? 'set' : action)) return failure;
    if (code === 0) return statuses[action].includes(doc.status)
      ? { status: doc.status, reason: null, mutated: false } : { ...failure, reason: 'unknown_status' };
    const error = doc.error;
    if ((code === 1 || code === 2) && typeof error?.code === 'string' && /^[a-z_]{1,64}$/.test(error.code)
      && typeof error.mutated === 'boolean') return { status: null, reason: error.code, mutated: error.mutated };
  } catch { /* Never retain helper prose or parse errors. */ }
  return failure;
}

type Result = Pick<Job, 'status' | 'reason' | 'mutated' | 'health' | 'candidates' | 'removed'> & { state?: 'rejected'; changes?: string[]; deployments?: Job['deployments'] };
export type Run = (step: keyof typeof jobMinutes, args: string[], cwd?: string, childOptions?: { orbiCli: string; env?: NodeJS.ProcessEnv }) => Promise<{ code: number | null; stdout: string }>;
const failed = (reason: string): Result => ({ status: null, reason, mutated: false });

const success = { status: null, reason: null, mutated: false };
function pruneResult(stdout: string, apply: boolean, code: number | null): Result {
  const doc = JSON.parse(stdout);
  if (doc.action !== 'prune') return failed('unknown_status');
  if (code !== 0) {
    const result = failed(doc.error?.code === 'prune_target_changed' ? 'prune_target_changed' : `exit_${code ?? 1}`);
    // Kit can remove unit files before detecting drift, then aborts before worktree cleanup.
    if (apply && Array.isArray(doc.removed) && doc.removed.length) {
      result.mutated = true;
      result.removed = { units: doc.removed.length, worktrees: 0 };
    }
    return result;
  }
  if (doc.dry_run !== !apply) return failed('unknown_status');
  if (apply) {
    const removed = z.array(z.unknown());
    const rows = z.array(z.object({ removed })).parse(doc.worktrees);
    return { ...success, removed: { units: removed.parse(doc.removed).length,
      worktrees: rows.reduce((sum, row) => sum + row.removed.length, 0) } };
  }
  const units = z.array(z.object({ prefix: z.string(), reason: z.string() })).parse(doc.candidates);
  const rows = z.array(z.object({ repo: repositoryName, candidates: z.array(z.object({ issue: z.int().positive() })) })).parse(doc.worktrees);
  return { ...success, candidates: candidates.parse([
    ...units.map(({ prefix, reason }) => ({ kind: 'unit_template', name: prefix, reason })),
    ...rows.flatMap(row => row.candidates.map(({ issue }) => ({ kind: 'worktree', name: `${row.repo}#${issue}` }))),
  ]) };
}

function updateAllResult(code: number | null, stdout: string, ids: Map<string, string>): Result {
  let doc;
  try { doc = JSON.parse(stdout); } catch { return failed(`exit_${code ?? 1}`); }
  const complete = code === 0 && doc?.status === 'complete';
  if (!complete && !(code === 1 && doc?.status === 'incomplete')) {
    return code === 0 ? failed('unknown_status') : receipt('update', code, stdout);
  }
  if (!Array.isArray(doc.deployments)) return failed('unknown_status');
  const deployments = [];
  for (const row of doc.deployments) {
    deployments.push(updateRow.parse({
      deploymentId: ids.get(row.config) ?? null, repo: row.repo ?? null, status: row.status,
      oldVersion: row.old_version ?? null, newVersion: row.new_version ?? null,
      error: row.error?.code ?? null, mutated: row.error?.mutated ?? false,
    }));
  }
  return { status: complete ? 'complete' : null, reason: complete ? null : 'incomplete',
    mutated: deployments.some(row => row.mutated), deployments };
}

type Snapshot = Awaited<ReturnType<GitHubReader['ticketSnapshot']>>;
function ticketResult(command: TicketCommand, code: number | null, before: Snapshot, after?: Snapshot): Result {
  const lastId = Math.max(0, ...before.comments.map(c => c.id));
  const marker = /^<!-- orbi-(amend|split|fix_base)-command(-rejected|-failed step=([a-zA-Z_][a-zA-Z_0-9 -]{0,79}))? comment=[^>\n]+ -->$/;
  for (const comment of after?.comments ?? []) {
    if (comment.id <= lastId) continue;
    const lines = comment.body.trimEnd().replace(/\r?\n<!-- runner=[^>]+ -->$/, '').trimEnd().split(/\r?\n/);
    const match = lines.pop()?.match(marker);
    if (match?.[1] !== command) continue;
    if (code === 1 && match[2] === '-rejected') return { state: 'rejected', status: null, reason: null, mutated: false };
    if (code === 1 && match[3]) return failed(match[3]);
    if (code === 0 && !match[2] && command !== 'amend') {
      const changes = lines.flatMap(line => line.match(/^(?:-|created|reused|已创建|已复用) (#[1-9]\d*)\b/)?.[1] ?? []);
      return { status: null, reason: null, mutated: false, changes };
    }
    break;
  }
  if (code !== 0) return failed(`exit_${code ?? 1}`);
  const section = command === 'amend' && after?.body.match(/^## (?:Acceptance|验收)\r?\n(?:- [^\n]+\n)+\s*<!-- orbi:acceptance:v1 -->/m);
  return { status: null, reason: null, mutated: false, changes: section ? section[0].split(/\r?\n/).filter(line => /^#|^- /.test(line)) : [] };
}

export class Jobs {
  private cards = new Map<string, { repo: string; home: string; result: z.infer<typeof suggestions> }>();
  private history: Job[] = [];
  private running = new Map<string, (reason: 'timeout' | 'interrupted') => void>();
  private sequence = 0;
  private disposed = false;
  constructor(private config: ConfigRepository) {}

  private prune() {
    const cutoff = Date.now() - 86400000;
    for (const [id, saved] of this.cards) if (Date.parse(saved.result.observedAt) <= cutoff) this.cards.delete(id);
    let remaining = 50 - this.running.size;
    this.history = this.history.filter(job => !job.endedAt || (Date.parse(job.endedAt) > cutoff && remaining-- > 0));
  }
  list(deploymentId?: string) {
    this.prune();
    return this.history.filter(job => !deploymentId || job.deploymentId === deploymentId).map(job => ({ ...job }));
  }
  suggestions(deploymentId: string) {
    this.prune();
    const saved = this.cards.get(deploymentId);
    if (!saved) return null;
    const deployment = this.config.resolve(deploymentId);
    return saved.repo === deployment.repo && saved.home === deployment.deployHome ? saved.result : null;
  }
  suggest(deploymentId: string, count: number) {
    let deployment;
    try { deployment = this.config.resolve(deploymentId); }
    catch { return { refused: 'deployment_unavailable' } as const; }
    const { configPath, repo, deployHome, orbiCli } = deployment;
    return this.launch(deploymentId, { deploymentId, action: 'suggest' }, async (run, job) => {
      const { env, privateValues } = await this.config.ports.jobEnvironment('suggest', deployment);
      const { code, stdout } = await run('suggest', ['suggest', '--config', configPath, '--repo', repo, '--json', '--count', String(count)], deployHome, { orbiCli, env });
      if (code !== 0 || job.state !== 'running') return failed('suggest_failed');
      const doc = JSON.parse(stdout);
      if (typeof doc?.version === 'number' && doc.version !== 1) return failed('unsupported_version');
      const parsed = suggestionDocument.safeParse(doc);
      if (!parsed.success || parsed.data.repo !== repo || parsed.data.suggestions.length > count) return failed('suggest_failed');
      // Never publish credentials or a session path echoed in model-authored text.
      const hidden = [parsed.data.session_dir, ...privateValues];
      const items = parsed.data.suggestions;
      if (items.some(item => [item.title, item.why, item.code, item.body].some(text =>
        text && hidden.some(value => text.includes(value))))) return failed('suggest_failed');
      const result = { observedAt: new Date().toISOString(), items };
      this.cards.set(deploymentId, { repo, home: deployHome, result });
      return { status: null, reason: null, mutated: false };
    });
  }
  async act(input: Request) {
    if (this.disposed) return { refused: 'disposed' } as const;
    if (this.running.has('host:update') || this.running.has('host:prune')
      || ((input.action === 'update_all' || input.action === 'prune') && this.running.size)) return { refused: 'busy' } as const;
    if (input.action === 'notify') {
      let deployment;
      try { deployment = this.config.resolve(input.deploymentId); }
      catch { return { refused: 'deployment_unavailable' } as const; }
      const { deployHome, orbiCli, configPath } = deployment;
      return this.launch(input.deploymentId, input, async run => {
        const { env } = await this.config.ports.jobEnvironment('notify', deployment);
        const { code } = await run('notify', ['notify', 'test', '--config', configPath], deployHome, { orbiCli, env });
        return code === 0 ? success : failed(`exit_${code ?? 1}`);
      });
    }
    if (input.action === 'milestone') {
      const { deploymentId, title } = input;
      let deployment;
      try { deployment = this.config.resolve(deploymentId); }
      catch { return { refused: 'deployment_unavailable' } as const; }
      const { configPath, deployHome, orbiCli } = deployment;
      return this.launch(deploymentId, { deploymentId, action: 'milestone', title }, async run => {
        const { code } = await run('milestone', ['milestone', 'set', '--config', configPath, title], deployHome, { orbiCli });
        return code === 0 ? { status: 'applied', reason: null, mutated: false } : failed(`exit_${code ?? 1}`);
      });
    }
    const script = await installedHelper();
    if (this.disposed) return { refused: 'disposed' } as const;
    if (!script) {
      this.config.invalidate();
      return { refused: 'helper_missing' } as const;
    }
    if (input.action === 'prune') {
      if (this.running.size) return { refused: 'busy' } as const;
      const apply = input.previewId !== undefined;
      if (apply) {
        const preview = this.list().find(job => job.action === 'prune');
        if (!preview?.candidates?.length || preview.id !== input.previewId || preview.state !== 'succeeded')
          return { refused: 'prune_target_changed' } as const;
      }
      return this.launch('host:prune', { deploymentId: null, action: 'prune' }, async run => {
        const args = apply ? ['prune', '--apply', '--json'] : ['prune', '--json'];
        const { code, stdout } = await run('prune', ['-B', script, ...args]);
        return pruneResult(stdout, apply, code);
      });
    }
    if (input.action === 'update_all') {
      return this.launch('host:update', { deploymentId: null, action: 'update_all' }, async run => {
        const ids = new Map(this.config.catalog().entries.filter(e => e.status === 'available')
          .map(e => [this.config.resolve(e.id).configPath, e.id]));
        const { code, stdout } = await run('update_all', ['-B', script, 'update', 'all', '--wait-minutes', '50', '--json']);
        return updateAllResult(code, stdout, ids);
      });
    }
    if (input.action === 'create') {
      const choice = await prepare(this.config, input);
      if (typeof choice === 'string') return { refused: choice } as const;
      const { dir, provider, model, path } = choice;
      return this.launch(dir.toLowerCase(), { deploymentId: null, action: 'create' }, async (run, job) => {
        if (choice.clone) {
          job.phase = 'clone';
          const { code } = await run('clone', ['repo', 'clone', input.repo, dir]);
          if (code !== 0) return failed(`exit_${code ?? 1}`);
          if (await checkout(this.config, dir, input.repo) !== 'match') return failed('checkout_conflict');
        }
        job.phase = 'start';
        const { code, stdout } = await run('start', ['-B', script, 'start', '--repo-dir', dir,
          '--pi-providers', path, '--pi-provider', provider, '--pi-model', model,
          ...(input.allowMetered ? ['--allow-metered'] : []), '--json'], dir);
        const result = receipt('start', code, stdout);
        if (result.reason || input.slots === 1) return result;
        job.phase = 'slots';
        let target = JSON.parse(stdout).preparation?.target;
        if (!target) {
          this.config.invalidate();
          await this.config.refresh();
          const entry = this.config.catalog().entries.find(e => e.status === 'available' && e.repo.toLowerCase() === input.repo.toLowerCase());
          if (entry) target = this.config.resolve(entry.id).configPath;
        }
        if (typeof target !== 'string' || !isAbsolute(target)) return failed('deployment_unavailable');
        const set = await run('slots', ['-B', script, 'set', target, 'slots', String(input.slots), '--json'], dir);
        return receipt('slots', set.code, set.stdout);
      });
    }
    const { deploymentId, action } = input;
    let deployment;
    try { deployment = this.config.resolve(deploymentId); }
    catch { return { refused: 'deployment_unavailable' } as const; }
    const { repoDir, configPath } = deployment;
    if (this.running.has(repoDir.toLowerCase())) return { refused: 'busy' } as const;
    if (action === 'remove') {
      return this.launch(deploymentId, { deploymentId, action }, async (run, job) => {
        const result = await removeDeployment(deployment, script, run, () => job.state === 'running');
        if (!result.reason) {
          this.config.invalidate();
          await this.config.refresh();
        }
        return result;
      });
    }
    if (input.action === 'model') {
      const choice = selections(this.config).models.get(input.modelKey);
      if (!choice) return { refused: 'model_unavailable' } as const;
      const model = `${choice.provider}/${choice.model}`;
      return this.launch(deploymentId, { deploymentId, action, model }, async run => {
        const { code, stdout } = await run('model', ['-B', script, 'set', configPath, 'model', model,
          ...(choice.thinking ? [choice.thinking] : []), ...(input.allowMetered ? ['--allow-metered'] : []), '--json'], repoDir);
        return receipt('model', code, stdout);
      });
    }
    const args = input.action === 'slots' ? ['set', configPath, 'slots', String(input.slots), '--json']
      : [input.action, '--repo-dir', repoDir, '--config', configPath, '--json'];
    return this.launch(deploymentId, { deploymentId, action }, async run => {
      const { code, stdout } = await run(action, ['-B', script, ...args], repoDir);
      if (action === 'health') {
        const doc = JSON.parse(stdout);
        if (doc.action !== 'health' || code !== 0) return failed(`exit_${code ?? 1}`);
        return { ...success, health: health.parse({ ...doc.data, state: doc.state }) };
      }
      return receipt(action, code, stdout);
    });
  }

  async ticket({ deploymentId, issue, command, expected }: CommandRequest, github: GitHubReader) {
    try {
      const { deployHome, orbiCli, configPath, repo } = this.config.resolve(deploymentId);
      const key = `ticket:${repo.toLowerCase()}:${issue}`;
      if (this.running.has(key)) return { refused: 'busy' } as const;
      const before = await github.ticketSnapshot(deploymentId, issue);
      if (before.changed || before.ticket?.command !== command || (expected &&
        (expected.commentId !== before.ticket.commentId || expected.updatedAt !== before.ticket.updatedAt))) return { refused: 'stale' } as const;
      const result = this.launch(key, { deploymentId, action: 'ticket', kind: 'ticket', issue, command }, async run => {
        const verb = command === 'fix_base' ? 'fix-base' : command;
        const { code } = await run('ticket', [verb, '--config', configPath, '--repo', repo, '--issue', String(issue)], deployHome, { orbiCli });
        const after = await github.ticketSnapshot(deploymentId, issue).catch(() => undefined);
        return ticketResult(command, code, before, after);
      });
      return result.jobId ? result : { refused: 'busy' } as const;
    } catch { return { refused: 'stale' } as const; }
  }

  private launch(key: string, identity: { deploymentId: string | null; action: Request['action'] | 'suggest'; model?: string; title?: string }
    | { deploymentId: string; action: 'ticket'; kind: 'ticket'; issue: number; command: TicketCommand },
    work: (run: Run, job: Job) => Promise<Result>) {
    if (this.disposed) return { refused: 'disposed' } as const;
    if (this.running.has('host:update') || this.running.has('host:prune')
      || ((identity.action === 'update_all' || identity.action === 'prune') && this.running.size)
      || this.history.some(job => job.state === 'running' && job.deploymentId === identity.deploymentId
        && (identity.action === 'remove' || job.action === 'remove'))
      || this.running.has(key) || this.running.size >= 2) return { refused: 'busy' } as const;
    const job: Job = { id: `job-${++this.sequence}`, ...identity, state: 'running',
      status: null, reason: null, mutated: false, startedAt: new Date().toISOString(), endedAt: null };
    this.history.unshift(job);
    let kill: (() => void) | undefined;
    let deadline: NodeJS.Timeout | undefined;
    const finish = (result: Result) => {
      if (job.state !== 'running') return;
      clearTimeout(deadline);
      this.running.delete(key);
      Object.assign(job, result, { state: result.state ?? (result.reason ? 'failed' : 'succeeded'), endedAt: new Date().toISOString() });
      this.config.invalidate();
    };
    const terminate = (reason: 'timeout' | 'interrupted') => {
      kill?.();
      finish(failed(reason));
      if (reason === 'interrupted') console.info('Orbi shutdown', job);
    };
    if (job.action === 'remove') deadline = setTimeout(() => terminate('timeout'), jobMinutes.remove * 60000);
    this.running.set(key, terminate);
    this.prune();
    const run: Run = (step, args, cwd, childOptions) => new Promise((done, reject) => {
      if (job.state !== 'running') return reject();
      const child = spawn(childOptions?.orbiCli ?? (step === 'remove' ? 'systemctl' : step === 'clone' ? 'gh' : 'python3'), args, {
        env: step === 'remove' ? { ...process.env, LC_ALL: 'C', SYSTEMD_COLORS: '0' } : step === 'clone' ? { ...process.env, GH_HOST: 'github.com' } : childOptions?.env,
        cwd, detached: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'],
      });
      const timer = deadline ? undefined : setTimeout(() => terminate('timeout'), jobMinutes[step] * 60000);
      kill = () => {
        clearTimeout(timer);
        if (child.pid) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
        }
      };
      let stdout: string | null = step === 'ticket' || step === 'notify' ? null : '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout = stdout !== null && stdout.length + chunk.length <= 1048576 ? stdout + chunk : null;
      });
      child.stdout.on('error', () => { stdout = null; });
      child.on('error', () => done({ code: null, stdout: '' }));
      child.on('close', code => {
        clearTimeout(timer);
        kill = undefined;
        done({ code: step === 'remove' && stdout === null ? null : code, stdout: stdout ?? '' });
      });
    });
    void work(run, job).then(finish, () => finish(failed(job.action === 'suggest' ? 'suggest_failed' : 'process_failed')));
    return { jobId: job.id };
  }
  shutdown() {
    this.disposed = true;
    for (const terminate of this.running.values()) terminate('interrupted');
    this.cards.clear();
    this.history = [];
  }
}
