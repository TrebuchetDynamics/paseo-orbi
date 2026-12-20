import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { boundedFile, readBytes } from './read-ports';
import type { ConfigRepository } from './config';
import { jobMinutes, type Job, type Request } from '../shared/jobs';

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

const statuses: Record<Job['action'], NonNullable<Job['status']>[]> = {
  start: ['started', 'already-running'], stop: ['stopped'], update: ['updated', 'up_to_date', 'unchanged'], slots: ['applied'],
};
function receipt(action: Job['action'], code: number | null, stdout: string): Pick<Job, 'status' | 'reason' | 'mutated'> {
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

export class Jobs {
  private history: Job[] = [];
  private running = new Map<string, (reason: 'timeout' | 'interrupted') => void>();
  private sequence = 0;
  private disposed = false;
  constructor(private config: ConfigRepository) {}

  private prune() {
    const cutoff = Date.now() - 86400000;
    let remaining = 50 - this.running.size;
    this.history = this.history.filter(job => !job.endedAt || (Date.parse(job.endedAt) > cutoff && remaining-- > 0));
  }
  list(deploymentId?: string) {
    this.prune();
    return this.history.filter(job => !deploymentId || job.deploymentId === deploymentId).map(job => ({ ...job }));
  }
  async act(input: Request) {
    const { deploymentId, action } = input;
    const script = await installedHelper();
    // No await between checking capacity, resolving the current deployment and registering the child.
    if (this.disposed) return { refused: 'disposed' } as const;
    if (this.running.has(deploymentId) || this.running.size >= 2) return { refused: 'busy' } as const;
    if (!script) {
      this.config.invalidate();
      return { refused: 'helper_missing' } as const;
    }
    let deployment;
    try { deployment = this.config.resolve(deploymentId); }
    catch { return { refused: 'deployment_unavailable' } as const; }
    const { repoDir, configPath } = deployment;
    const args = input.action === 'slots' ? ['set', configPath, 'slots', String(input.slots), '--json']
      : [input.action, '--repo-dir', repoDir, '--config', configPath, '--json'];
    const child = spawn('python3', ['-B', script, ...args], {
      cwd: repoDir, detached: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const job: Job = { id: `job-${++this.sequence}`, deploymentId, action, state: 'running',
      status: null, reason: null, mutated: false, startedAt: new Date().toISOString(), endedAt: null };
    this.history.unshift(job);
    const finish = (result: Pick<Job, 'status' | 'reason' | 'mutated'>) => {
      if (job.state !== 'running') return;
      clearTimeout(timer);
      this.running.delete(deploymentId);
      Object.assign(job, result, { state: result.reason ? 'failed' : 'succeeded', endedAt: new Date().toISOString() });
      this.config.invalidate();
    };
    const terminate = (reason: 'timeout' | 'interrupted') => {
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
      }
      finish({ status: null, reason, mutated: false });
      if (reason === 'interrupted') console.info('Orbi shutdown', job);
    };
    this.running.set(deploymentId, terminate);
    this.prune();
    const timer = setTimeout(() => terminate('timeout'), jobMinutes[action] * 60000);
    let stdout: string | null = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout = stdout !== null && stdout.length + chunk.length <= 1048576 ? stdout + chunk : null;
    });
    child.stdout.on('error', () => { stdout = null; });
    child.on('error', () => finish(receipt(action, null, '')));
    child.on('close', code => finish(receipt(action, code, stdout ?? '')));
    return { jobId: job.id };
  }
  shutdown() {
    this.disposed = true;
    for (const terminate of this.running.values()) terminate('interrupted');
    this.history = [];
  }
}
