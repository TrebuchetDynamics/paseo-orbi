import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { boundedFile, readBytes } from './read-ports';
import { prepare, checkout } from './create-deployment';
import type { ConfigRepository } from './config';
import { z } from 'zod';
import { suggestions, jobMinutes, type Job, type Request } from '../shared/jobs';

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
type Action = Exclude<Job['action'], 'create' | 'suggest'>;
const statuses: Record<Action, NonNullable<Job['status']>[]> = {
  start: ['started', 'already-running'], stop: ['stopped'], update: ['updated', 'up_to_date', 'unchanged'], slots: ['applied'],
};
function receipt(action: Action, code: number | null, stdout: string): Pick<Job, 'status' | 'reason' | 'mutated'> {
  const failure = { status: null, reason: `exit_${code ?? 1}`, mutated: false };
  try {
    const doc = JSON.parse(stdout);
    if (doc.action !== (action === 'slots' ? 'set' : action)) return failure;
    if (code === 0) return statuses[action].includes(doc.status)
      ? { status: doc.status, reason: null, mutated: false } : { ...failure, reason: 'unknown_status' };
    const error = doc.error;
    if ((code === 1 || code === 2) && typeof error?.code === 'string' && /^[a-z_]{1,64}$/.test(error.code)
      && typeof error.mutated === 'boolean') return { status: null, reason: error.code, mutated: error.mutated };
  } catch { /* Never retain helper prose or parse errors. */ }
  return failure;
}

type Result = Pick<Job, 'status' | 'reason' | 'mutated'>;
type Run = (step: Action | 'clone' | 'suggest', args: string[], cwd?: string, childOptions?: { orbiCli: string; env: NodeJS.ProcessEnv }) => Promise<{ code: number | null; stdout: string }>;
const failed = (reason: string): Result => ({ status: null, reason, mutated: false });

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
    return this.launch(deploymentId, deploymentId, 'suggest', async (run, job) => {
      const env = await this.config.ports.suggestEnvironment(deployment);
      const { code, stdout } = await run('suggest', ['suggest', '--config', configPath, '--repo', repo, '--json', '--count', String(count)], deployHome, { orbiCli, env });
      if (code !== 0 || job.state !== 'running') return failed('suggest_failed');
      const doc = JSON.parse(stdout);
      if (typeof doc?.version === 'number' && doc.version !== 1) return failed('unsupported_version');
      const parsed = suggestionDocument.safeParse(doc);
      if (!parsed.success || parsed.data.repo !== repo || parsed.data.suggestions.length > count) return failed('suggest_failed');
      // Never publish credentials or a session path echoed in model-authored text.
      const hidden = [parsed.data.session_dir];
      for (const [name, value] of Object.entries(env)) {
        if (value && /key|token|secret|password|credential/i.test(name)) hidden.push(value);
      }
      const items = parsed.data.suggestions;
      if (items.some(item => [item.title, item.why, item.code, item.body].some(text =>
        text && hidden.some(value => text.includes(value))))) return failed('suggest_failed');
      const result = { observedAt: new Date().toISOString(), items };
      this.cards.set(deploymentId, { repo, home: deployHome, result });
      return { status: null, reason: null, mutated: false };
    });
  }
  async act(input: Request) {
    const script = await installedHelper();
    if (this.disposed) return { refused: 'disposed' } as const;
    if (!script) {
      this.config.invalidate();
      return { refused: 'helper_missing' } as const;
    }
    if (input.action === 'create') {
      const choice = await prepare(this.config, input);
      if (typeof choice === 'string') return { refused: choice } as const;
      const { dir, provider, model, path } = choice;
      return this.launch(dir.toLowerCase(), null, 'create', async (run, job) => {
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
    const args = input.action === 'slots' ? ['set', configPath, 'slots', String(input.slots), '--json']
      : [input.action, '--repo-dir', repoDir, '--config', configPath, '--json'];
    return this.launch(deploymentId, deploymentId, action, async run => {
      const { code, stdout } = await run(action, ['-B', script, ...args], repoDir);
      return receipt(action, code, stdout);
    });
  }

  private launch(key: string, deploymentId: string | null, action: Job['action'], work: (run: Run, job: Job) => Promise<Result>) {
    if (this.disposed) return { refused: 'disposed' } as const;
    if (this.running.has(key) || this.running.size >= 2) return { refused: 'busy' } as const;
    const job: Job = { id: `job-${++this.sequence}`, deploymentId, action, state: 'running',
      status: null, reason: null, mutated: false, startedAt: new Date().toISOString(), endedAt: null };
    this.history.unshift(job);
    let kill: (() => void) | undefined;
    const finish = (result: Result) => {
      if (job.state !== 'running') return;
      this.running.delete(key);
      Object.assign(job, result, { state: result.reason ? 'failed' : 'succeeded', endedAt: new Date().toISOString() });
      this.config.invalidate();
    };
    const terminate = (reason: 'timeout' | 'interrupted') => {
      kill?.();
      finish(failed(reason));
      if (reason === 'interrupted') console.info('Orbi shutdown', job);
    };
    this.running.set(key, terminate);
    this.prune();
    const run: Run = (step, args, cwd, childOptions) => new Promise((done, reject) => {
      if (job.state !== 'running') return reject();
      const child = spawn(childOptions?.orbiCli ?? (step === 'clone' ? 'gh' : 'python3'), args, {
        env: step === 'clone' ? { ...process.env, GH_HOST: 'github.com' } : childOptions?.env,
        cwd, detached: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'],
      });
      const timer = setTimeout(() => terminate('timeout'), jobMinutes[step] * 60000);
      kill = () => {
        clearTimeout(timer);
        if (child.pid) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
        }
      };
      let stdout: string | null = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout = stdout !== null && stdout.length + chunk.length <= 1048576 ? stdout + chunk : null;
      });
      child.stdout.on('error', () => { stdout = null; });
      child.on('error', () => done({ code: null, stdout: '' }));
      child.on('close', code => {
        clearTimeout(timer);
        kill = undefined;
        done({ code, stdout: stdout ?? '' });
      });
    });
    void work(run, job).then(finish, () => finish(failed(action === 'suggest' ? 'suggest_failed' : 'process_failed')));
    return { jobId: job.id };
  }
  shutdown() {
    this.disposed = true;
    for (const terminate of this.running.values()) terminate('interrupted');
    this.cards.clear();
    this.history = [];
  }
}
