import { constants } from 'node:fs';
import { lstat, realpath, stat, open, opendir } from 'node:fs/promises';
import { dirname, isAbsolute, normalize, relative, resolve, sep } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { StatusReader } from './status';
import { OrbiCli, orbiFailure, policyExit } from './orbi-cli';
import { milestoneTitle, repositoryName } from '../shared/jobs';
import type { ConfigRepository, ValidatedDeployment } from './config';
import { artifactNames, type ArtifactMetadata } from '../shared/blockers';
import type { WorkspaceShortcutStatus } from '../shared/workspace-shortcut';
import { issueBrowseStates, validIssueLabel, type IssueBrowseState } from '../shared/issues';
import { WorkspaceShortcutInspector } from './workspace-shortcut';

export class GithubAccountError extends Error {
  constructor(readonly code: 'not_installed' | 'auth_denied') { super(code); }
}
export class LabelError extends Error {
  constructor(readonly reason: 'forbidden' | 'rate_limited') { super(reason); }
}
export class ReadError extends Error {
  constructor(public readonly code: 'unsafe_path' | 'read_failed' | 'read_limit' | 'disposed' | 'process_failed' | 'process_timeout' | 'process_limit' | 'rate_limited') { super(code); }
}
export const FILE_LIMIT = 256 * 1024;
export function absolutePath(path: string): boolean {
  return isAbsolute(path) && normalize(path) === path && !/[$~\x00-\x1f\x7f]/.test(path)
    && !path.split(sep).some(p => p === '.git' || p === 'env' || /^(?:lock|locks|lockfile|package-lock\.json|npm-shrinkwrap\.json)$/i.test(p) || /(?:\.lock$|provider)/i.test(p));
}

// Internal only: callers select finite approved files; no client path reaches this function.
async function checkedFile(root: string, path: string, metadataOnly: boolean, lifetime: { expired: boolean; close: () => Promise<void> }, range?: { start: number; length: number }, envFor?: 'suggest' | 'notify') {
  const deploymentEnv = envFor && path === resolve(root, '.orbi/env');
  if (!absolutePath(root) || (!deploymentEnv && !absolutePath(path))) throw new ReadError('unsafe_path');
  const rel = relative(root, path);
  if (rel.startsWith('..' + sep) || rel === '..' || isAbsolute(rel)) throw new ReadError('unsafe_path');
  try {
    // Reject symlink components (including authorized roots), not merely a final symlink.
    if (await realpath(root) !== root) throw new ReadError('unsafe_path');
    if (lifetime.expired) throw new ReadError('read_limit');
    if (await realpath(path) !== path) throw new ReadError('unsafe_path');
    if (lifetime.expired) throw new ReadError('read_limit');
    const before = await lstat(path);
    if (!before.isFile()) throw new ReadError('unsafe_path');
    if (lifetime.expired) throw new ReadError('read_limit');
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    lifetime.close = () => handle.close();
    try {
      if (lifetime.expired) throw new ReadError('read_limit');
      const opened = await handle.stat();
      if (lifetime.expired) throw new ReadError('read_limit');
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || await realpath(path) !== path) throw new ReadError('unsafe_path');
      const after = await lstat(path);
      if (after.dev !== opened.dev || after.ino !== opened.ino) throw new ReadError('unsafe_path');
      const metadata = { size: opened.size, mtimeMs: opened.mtimeMs, identity: `${opened.dev}:${opened.ino}` };
      if (metadataOnly) return metadata;
      if (!range && opened.size > FILE_LIMIT) throw new ReadError('read_limit');
      const limit = range?.length ?? FILE_LIMIT;
      const bytes = Buffer.alloc(limit + (range ? 0 : 1));
      let count = 0;
      while (count < bytes.length) {
        if (lifetime.expired) throw new ReadError('read_limit');
        const chunk = await handle.read(bytes, count, bytes.length - count, (range?.start ?? 0) + count);
        if (!chunk.bytesRead) break;
        count += chunk.bytesRead;
      }
      if (count > limit) throw new ReadError('read_limit');
      const final = await handle.stat();
      if (final.size !== opened.size || final.mtimeMs !== opened.mtimeMs || final.ctimeMs !== opened.ctimeMs) throw new ReadError('read_failed');
      if (lifetime.expired) throw new ReadError('read_limit');
      return range ? { ...metadata, bytes: bytes.subarray(0, count) } : bytes.subarray(0, count);
    } finally { await handle.close(); }
  } catch (error) { throw error instanceof ReadError ? error : new ReadError('read_failed'); }
}
async function boundedOperation<T>(work: (lifetime: { expired: boolean; close: () => Promise<void> }) => Promise<T>, signal?: AbortSignal) {
  const lifetime = { expired: false, close: async () => {} };
  let rejectCancellation!: (error: ReadError) => void;
  const cancellation = new Promise<never>((_, reject) => { rejectCancellation = reject; });
  const stop = (code: 'read_limit' | 'disposed') => {
    lifetime.expired = true;
    // Closing an OS file cannot cancel a stuck kernel operation. Bound the caller
    // regardless, close now when possible, and also close late opens in checkedFile.
    void lifetime.close().catch(() => undefined);
    rejectCancellation(new ReadError(code));
  };
  const abort = () => stop('disposed');
  const timer = setTimeout(() => stop('read_limit'), 10000);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (signal?.aborted) throw new ReadError('disposed');
    return await Promise.race([work(lifetime), cancellation]);
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
export async function boundedDirectory(path: string, signal?: AbortSignal) {
  return boundedOperation(async lifetime => {
    try {
      if (!absolutePath(path) || await realpath(path) !== path) throw new ReadError('unsafe_path');
      if (lifetime.expired) throw new ReadError('read_limit');
      if (!(await stat(path)).isDirectory()) throw new ReadError('unsafe_path');
      if (lifetime.expired) throw new ReadError('read_limit');
    } catch (error) { throw error instanceof ReadError ? error : new ReadError('read_failed'); }
  }, signal);
}
export async function boundedFile(root: string, path: string, metadataOnly = false, signal?: AbortSignal) {
  return boundedOperation(lifetime => checkedFile(root, path, metadataOnly, lifetime), signal);
}
export async function readBytes(root: string, path: string, signal?: AbortSignal): Promise<Buffer> {
  return await boundedFile(root, path, false, signal) as Buffer;
}
// systemd EnvironmentFile: no expansion or shell evaluation.
function environmentFile(bytes: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  for (const char of text) {
    const n = char.codePointAt(0)!;
    if (!n || n === 0xfeff || (n >= 0xfdd0 && n <= 0xfdef) || (n & 0xffff) >= 0xfffe) throw new ReadError('read_failed');
  }
  const values: Record<string, string> = Object.create(null);
  let i = 0;
  while (i < text.length) {
    const end = text.indexOf('\n', i);
    const line = text.slice(i, end < 0 ? undefined : end);
    const assignment = line.match(/^[ \t\r]*([A-Za-z_][A-Za-z_0-9]*)[ \t\r]*=[ \t\r]*/);
    if (!assignment) { i += line.length + 1; continue; }
    i += assignment[0].length;
    let quote = '', value = '', spaces = '', unquoted = false;
    while (i < text.length) {
      const c = text[i++];
      if (quote && c === quote) { quote = ''; continue; }
      if (!quote) {
        if (c === '\n') break;
        if (!unquoted && (c === '"' || c === "'")) { quote = c; continue; }
        if (' \t\r'.includes(c)) { if (unquoted) spaces += c; continue; }
        unquoted = true;
      }
      if (c === '\\' && quote !== "'") {
        value += spaces;
        spaces = '';
        if (i === text.length) break;
        if (text[i] === '\n') { i++; continue; }
        if (!quote || '"\\$`'.includes(text[i])) { value += text[i++]; continue; }
      }
      value += spaces + c;
      spaces = '';
    }
    values[assignment[1]] = value;
  }
  return values;
}

// Shared bounded child execution for every fixed operation: no shell, stdin
// ignored, at most four concurrent children per tool, 10 seconds (20 for Orbi) and
// 1 MiB combined stdout/stderr. Timeout and disposal kill each child's own
// process group (helpers can inherit the output pipes), then reap the child.
type Waiter = { start(): void; dispose(): void };
type ChildPool = { active: number; manual: Waiter[]; background: Waiter[] };
class ChildOperations {
  private readonly pools = new Map<string, ChildPool>();
  private disposed = false;

  private wait(queue: Waiter[], timeoutMs: number) {
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        start() { clearTimeout(timer); resolve(); },
        dispose() { clearTimeout(timer); reject(new ReadError('disposed')); },
      };
      const timer = setTimeout(() => {
        queue.splice(queue.indexOf(waiter), 1);
        reject(new ReadError('process_limit'));
      }, Math.min(15000, timeoutMs));
      queue.push(waiter);
    });
  }

  constructor(private readonly children: Map<ChildProcess, () => Promise<void>>) {}
  async run(command: string, args: string[], timeoutMs: number, options: { priority?: boolean; deadline?: boolean; github?: boolean; githubWrite?: boolean; includeHttpError?: boolean; fixedLocale?: boolean; orbi?: Pick<ValidatedDeployment, 'deployHome'> & { configPath?: string } } = {}): Promise<string> {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > (options.orbi ? 20000 : 10000)) throw new ReadError('unsafe_path');
    const { githubWrite } = options;
    const env = command === 'git' ? { PATH: process.env.PATH, HOME: process.env.HOME, GIT_CEILING_DIRECTORIES: dirname(args[1]) }
      : githubWrite || options.github ? { ...process.env, GH_HOST: 'github.com' } : options.orbi ? { PATH: process.env.PATH, HOME: process.env.HOME, ORBI_CONFIG: options.orbi.configPath }
      : options.fixedLocale ? { ...process.env, LC_ALL: 'C', LANG: 'C', SYSTEMD_COLORS: '0' } : process.env;
    if (this.disposed) throw new ReadError('disposed');
    // Orbi binaries have distinct paths but share one tool budget.
    const tool = options.orbi ? 'orbi' : command;
    let pool = this.pools.get(tool);
    if (!pool) {
      pool = { active: 0, manual: [], background: [] };
      this.pools.set(tool, pool);
    }
    if (pool.active >= 4) {
      const queuedAt = Date.now();
      await this.wait(options.priority ? pool.manual : pool.background, timeoutMs);
      // Inventory and GitHub pass a remaining budget, not a fresh child timeout.
      const elapsed = Math.max(0, Date.now() - queuedAt);
      if (elapsed >= Math.min(timeoutMs, 15000)) timeoutMs = 0;
      else if (options.deadline) timeoutMs -= elapsed;
    } else pool.active++;
    return new Promise<string>((resolveResult, reject) => {
      if (this.disposed) throw new ReadError('disposed');
      if (timeoutMs <= 0) throw new ReadError('process_limit');
      const account = command === 'gh' && (args[1] === 'user' || args[1] === 'rate_limit');
      const spawnError = (error: unknown) => account && (error as NodeJS.ErrnoException)?.code === 'ENOENT'
        ? new GithubAccountError('not_installed') : new ReadError('process_failed');
      let child: ChildProcess;
      try { child = spawn(command, args, { shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env, cwd: options.orbi?.deployHome }); }
      catch (error) { reject(spawnError(error)); return; }
      let failure: Error | undefined;
      let length = 0;
      const output: Buffer[] = [], stderr: Buffer[] = [];
      const stop = (code: ReadError['code']) => {
        failure ??= new ReadError(code);
        // Linux server: give each operation its own process group so helpers
        // cannot keep stdout/stderr alive after the direct child is killed.
        if (child.pid) {
          try { process.kill(-child.pid, 'SIGKILL'); }
          catch { child.kill('SIGKILL'); }
        }
      };
      const timer = setTimeout(() => stop('process_timeout'), timeoutMs);
      const done = new Promise<void>(resolveDone => {
        child.once('close', code => {
          clearTimeout(timer); this.children.delete(child); resolveDone();
          if (failure) reject(failure);
          else {
            const text = Buffer.concat(output).toString('utf8');
            const diagnosticText = Buffer.concat(stderr).toString('utf8');
            if ((account || githubWrite) && code !== 0 && (code === 4 || /gh auth login|HTTP(?:\/[\d.]+)? 401\b/i.test(diagnosticText) || /^HTTP(?:\/[\d.]+)? 401\b/.test(text))) {
              reject(new GithubAccountError('auth_denied')); return;
            }
            // GitHub writes use plain gh api (no --include); gh reports HTTP failures on stderr.
            if (githubWrite && code !== 0) {
              const status = diagnosticText.match(/\bHTTP (403|429)\b/)?.[1];
              if (status) {
                reject(new LabelError(status === '429' || /rate limit/i.test(diagnosticText) ? 'rate_limited' : 'forbidden'));
                return;
              }
            }
            const problem = options.orbi && orbiFailure(diagnosticText);
            if (problem) { reject(new ReadError(problem)); return; }
            const diagnostic = options.orbi && args[0] === 'config' && policyExit(code, text);
            // gh exits nonzero for HTTP errors, but --include still supplies the
            // bounded status/headers needed for safe typed backoff. Never return stderr.
            if (code !== 0 && !diagnostic && !(options.includeHttpError && /^HTTP\//.test(text))) reject(new ReadError('process_failed'));
            else resolveResult(text);
          }
        });
      });
      this.children.set(child, () => { stop('disposed'); return done; });
      child.once('error', error => { failure ??= spawnError(error); });
      const collect = (stdout: boolean) => (chunk: Buffer) => {
        length += chunk.length;
        if (length > 1024 * 1024) stop('read_limit');
        else if (stdout && !failure) output.push(chunk);
        else if ((options.orbi || account || githubWrite) && !failure) stderr.push(chunk);
      };
      child.stdout!.on('data', collect(true)); child.stderr!.on('data', collect(false));
    }).finally(() => {
      // Transfer the reserved slot before a new arrival can take it.
      const next = pool.manual.shift() ?? pool.background.shift();
      if (next) next.start();
      else pool.active--;
    });
  }
  async dispose() {
    this.disposed = true;
    for (const pool of this.pools.values()) {
      for (const waiter of [...pool.manual.splice(0), ...pool.background.splice(0)]) waiter.dispose();
    }
    await Promise.all([...this.children.values()].map(stop => stop()));
  }
}

// One closed order per caller: the Issues browser reads newest updates first,
// while the Runs/Blockers scope scans creation order, which a later update or
// label change cannot move between pages of a live page-number scan.
export const issueOrders = ['updated_desc', 'created_asc'] as const;
export type IssueOrder = (typeof issueOrders)[number];

export type ProcessOperation =
  | { kind: 'gh-api-get'; resource: 'orbi-pulls'; issue: number; page: 1 }
  | { kind: 'systemctl-show'; slot: number; unit: 'service' | 'timer' }
  | { kind: 'journalctl'; slot: number }
  | { kind: 'gh-api-get'; resource: 'issues'; state: IssueBrowseState; label?: string; order: IssueOrder; page: number }
  | { kind: 'gh-api-get'; resource: 'comments' | 'dependencies' | 'issue'; issue: number; page: number }
  | { kind: 'gh-api-get'; resource: 'pull'; pr: number; page: number }
  | { kind: 'gh-api-get'; resource: 'checks'; sha: string; page: number };

export class ReadPorts {
  private disposed = false;
  private readonly lifetime = new AbortController();
  private readonly children = new Map<ChildProcess, () => Promise<void>>();
  private readonly operations = new ChildOperations(this.children);
  // One shared presence/type observer: at most one in-flight shortcut inspection per
  // plugin instance, with its own 1000 ms budget and capacity hold.
  private readonly shortcuts = new WorkspaceShortcutInspector();
  readonly orbi: OrbiCli;
  readonly status: StatusReader;
  constructor(private readonly repository: ConfigRepository) {
    this.orbi = new OrbiCli(repository, async (binary, args, orbi, priority) => {
      try {
        binary = await this.checkCli(binary, orbi.deployHome);
        this.assertActive();
        return await this.operations.run(binary, args, 20000, { orbi, priority });
      } catch (error) {
        const code = error instanceof ReadError ? error.code : 'process_failed';
        return { source: 'orbi', code: code === 'read_failed' || code === 'unsafe_path' ? 'process_failed' : code };
      }
    });
    this.status = new StatusReader(repository, this.orbi, () => this.clock());
  }
  clock() { return new Date(); }
  // Only these attributed selectors can reach worktree files. No path/cursor RPC.
  private tree(id: string, issue: number, runId: string) {
    this.assertActive();
    const deployment = this.repository.resolve(id);
    if (!Number.isSafeInteger(issue) || issue < 1 || !/^[0-9a-f]{8}$/.test(runId)) throw new ReadError('unsafe_path');
    return { root: deployment.repoDir, path: resolve(deployment.repoDir, '.worktrees', `orbi-${deployment.repo.replace('/', '-')}-issue-${issue}-${runId}`) };
  }
  private async names(root: string, path: string, match: (name: string, directory: boolean) => boolean, limit: number) {
    return boundedOperation(async lifetime => {
      if (!absolutePath(path) || !path.startsWith(root + sep) || await realpath(root) !== root || await realpath(path) !== path) throw new ReadError('unsafe_path');
      const directory = await opendir(path);
      lifetime.close = () => directory.close();
      const names: string[] = [];
      try {
        for await (const entry of directory) {
          if (lifetime.expired) throw new ReadError('read_limit');
          if (match(entry.name, entry.isDirectory()) && !entry.isSymbolicLink()) {
            names.push(entry.name);
            // Do not return an arbitrary filename/mtime-selected subset.
            if (names.length > limit) throw new ReadError('read_limit');
          }
        }
        return names.sort();
      } finally { await directory.close().catch(() => undefined); }
    }, this.lifetime.signal).catch(error => { throw error instanceof ReadError ? error : new ReadError('read_failed'); });
  }
  async worktrees(id: string, issue?: number) {
    this.assertActive();
    const deployment = this.repository.resolve(id);
    if (issue !== undefined && (!Number.isSafeInteger(issue) || issue < 1)) throw new ReadError('unsafe_path');
    const prefix = `orbi-${deployment.repo.replace('/', '-')}-issue-`;
    const parse = (name: string) => name.startsWith(prefix) ? name.slice(prefix.length).match(/^([1-9][0-9]*)-([0-9a-f]{8})$/) : null;
    const names = await this.names(deployment.repoDir, resolve(deployment.repoDir, '.worktrees'), (name, directory) => {
      const value = parse(name);
      return directory && !!value && Number.isSafeInteger(Number(value[1])) && (issue === undefined || Number(value[1]) === issue);
    }, 200);
    return names.map(name => { const match = parse(name)!; return { issue: Number(match[1]), runId: match[2] }; });
  }
  async sessions(id: string, issue: number, runId: string) {
    const tree = this.tree(id, issue, runId);
    return this.names(tree.root, resolve(tree.path, '.pi-session'), (name, directory) => !directory && /^[A-Za-z0-9_.-]{1,200}\.jsonl$/.test(name), 16);
  }
  async sessionRange(id: string, issue: number, runId: string, name: string, start: number, length: number) {
    const tree = this.tree(id, issue, runId);
    if (!/^[A-Za-z0-9_.-]{1,200}\.jsonl$/.test(name) || !Number.isSafeInteger(start) || start < 0 || !Number.isInteger(length) || length < 1 || length > FILE_LIMIT) throw new ReadError('unsafe_path');
    return await boundedOperation(lifetime => checkedFile(tree.root, resolve(tree.path, '.pi-session', name), false, lifetime, { start, length }), this.lifetime.signal) as { bytes: Buffer; size: number; identity: string; mtimeMs: number };
  }
  // Narrow metadata capability for one configured leaf: presence and type only.
  // No client path, no target read/follow/compare, no enumeration and no write.
  async shortcut(id: string): Promise<WorkspaceShortcutStatus> {
    this.assertActive();
    const deployment = this.repository.resolve(id);
    const result = await this.shortcuts.inspect(deployment.workspaceShortcut, deployment.shortcutProblem, () => this.disposed);
    return { deploymentId: deployment.id, state: result.state, observedAt: this.clock().toISOString(), problem: result.problem };
  }
  // Stat-only evidence. No scene path comes from a comment, client or directory scan.
  async statArtifact(id: string, issue: number, runId: string, name: ArtifactMetadata['name']): Promise<ArtifactMetadata> {
    this.assertActive();
    const deployment = this.repository.resolve(id);
    if (!Number.isSafeInteger(issue) || issue < 1 || !/^[0-9a-f]{8}$/.test(runId) || !artifactNames.includes(name)) throw new ReadError('unsafe_path');
    const empty = (status: ArtifactMetadata['status']): ArtifactMetadata => ({ name, status, size: null, modifiedAt: null });
    // Pinned gitops.worktree_path: exact repo slug, issue and selected formal run.
    const scene = `orbi-${deployment.repo.replace('/', '-')}-issue-${issue}-${runId}`;
    const parts = ['.worktrees', scene, ...(name === 'worktree' ? [] : name.split('/'))];
    try {
      return await boundedOperation(async lifetime => {
        if (!absolutePath(deployment.repoDir) || await realpath(deployment.repoDir) !== deployment.repoDir) return empty('invalid');
        let path = deployment.repoDir;
        for (let i = 0; i < parts.length; i++) {
          if (lifetime.expired) throw new ReadError('read_limit');
          path = resolve(path, parts[i]);
          const info = await lstat(path);
          if (lifetime.expired) throw new ReadError('read_limit');
          const directory = i < parts.length - 1 || name === 'worktree';
          if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile())) return empty('invalid');
          if (await realpath(path) !== path) return empty('invalid');
          if (i === parts.length - 1) {
            // Recheck identity after canonicalization to reject observed replacements.
            const after = await lstat(path);
            if (after.dev !== info.dev || after.ino !== info.ino || after.isSymbolicLink()) return empty('invalid');
            return { name, status: 'present', size: info.size, modifiedAt: info.mtime.toISOString() };
          }
        }
        return empty('invalid');
      }, this.lifetime.signal);
    } catch (error) {
      if (error instanceof ReadError && error.code === 'disposed') throw error;
      const code = (error as { code?: string }).code;
      return empty(code === 'ENOENT' ? 'missing' : code === 'ENOTDIR' ? 'invalid' : 'unreadable');
    }
  }
  private assertActive() { if (this.disposed) throw new ReadError('disposed'); }
  async process(id: string, operation: ProcessOperation, timeoutMs = 10000, priority = false): Promise<string> {
    this.assertActive();
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) throw new ReadError('unsafe_path');
    const deployment = this.repository.resolve(id);
    let command: string, args: string[];
    if (operation.kind === 'systemctl-show' || operation.kind === 'journalctl') {
      if (!Number.isInteger(operation.slot) || operation.slot < 1 || operation.slot > deployment.capacity) throw new ReadError('unsafe_path');
      const prefix = deployment.unitName === null ? 'orbi' : `orbi-${deployment.unitName}`;
      if (operation.kind === 'systemctl-show') {
        if (operation.unit !== 'service' && operation.unit !== 'timer') throw new ReadError('unsafe_path');
        command = 'systemctl';
        args = ['--user', 'show', `${prefix}@${operation.slot}.${operation.unit}`, '--property=Id,LoadState,ActiveState,SubState,UnitFileState,Result,ExecMainCode,ExecMainStatus,NRestarts,LastTriggerUSec,NextElapseUSecRealtime,NextElapseUSecMonotonic', '--no-pager'];
      } else {
        command = 'journalctl'; args = ['--user', '-u', `${prefix}@${operation.slot}.service`, '--no-pager', '--since', '-1 hour', '-n', '200', '-o', 'json'];
      }
    } else if (operation.kind === 'gh-api-get') {
      if (!Number.isInteger(operation.page) || operation.page < 1 || operation.page > 10) throw new ReadError('unsafe_path');
      const root = `repos/${deployment.repo}`;
      let endpoint: string;
      const paging = `per_page=100&page=${operation.page}`;
      if (operation.resource === 'issues') {
        // Server-side state and one exact literal label: both are fixed query
        // parameters of allowlisted fields, never command or URL text.
        if (!issueBrowseStates.includes(operation.state)) throw new ReadError('unsafe_path');
        if (!issueOrders.includes(operation.order)) throw new ReadError('unsafe_path');
        if (operation.label !== undefined && !validIssueLabel(operation.label)) throw new ReadError('unsafe_path');
        const label = operation.label === undefined ? '' : `&labels=${encodeURIComponent(operation.label)}`;
        const order = operation.order === 'created_asc' ? 'sort=created&direction=asc' : 'sort=updated&direction=desc';
        endpoint = `${root}/issues?state=${operation.state}${label}&${order}&${paging}`;
      } else if (operation.resource === 'comments' || operation.resource === 'dependencies' || operation.resource === 'issue') {
        if (!Number.isSafeInteger(operation.issue) || operation.issue < 1) throw new ReadError('unsafe_path');
        endpoint = `${root}/issues/${operation.issue}`;
        if (operation.resource !== 'issue') endpoint += `${operation.resource === 'comments' ? '/comments' : '/dependencies/blocked_by'}?${paging}`;
      } else if (operation.resource === 'orbi-pulls') {
        if (!Number.isSafeInteger(operation.issue) || operation.issue < 1) throw new ReadError('unsafe_path');
        const owner = deployment.repo.split('/')[0];
        endpoint = `${root}/pulls?state=open&head=${owner}:orbi/${deployment.repo.replace('/', '-')}-issue-${operation.issue}`;
      } else if (operation.resource === 'pull') {
        if (!Number.isSafeInteger(operation.pr) || operation.pr < 1) throw new ReadError('unsafe_path');
        endpoint = `${root}/pulls/${operation.pr}`;
      } else if (operation.resource === 'checks') {
        if (!/^[0-9a-f]{40}$/.test(operation.sha)) throw new ReadError('unsafe_path');
        endpoint = `${root}/commits/${operation.sha}/check-runs?${paging}`;
      } else throw new ReadError('unsafe_path');
      command = 'gh'; args = ['api', '--hostname', 'github.com', '--method', 'GET', '--include',
        '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2022-11-28', endpoint];
    } else throw new ReadError('unsafe_path');
    const github = operation.kind === 'gh-api-get';
    return this.operations.run(command, args, timeoutMs, { priority, includeHttpError: github, deadline: github });
  }
  async search(q: string, perPage: 10 | 20 | 100) {
    this.assertActive();
    if (!q || q.length > 256 || ![10, 20, 100].includes(perPage)) throw new ReadError('unsafe_path');
    const args = ['api', '--hostname', 'github.com', '--method', 'GET', '--include',
      '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2022-11-28', 'search/issues',
      '-f', `q=${q}`, '-f', `per_page=${perPage}`, '-f', 'sort=updated', '-f', 'order=desc'];
    return this.operations.run('gh', args, 10000, { includeHttpError: true, deadline: true });
  }
  async changeLabel(id: string, repo: string, issue: number, change: 'add' | 'remove', label: string) {
    this.assertActive();
    const deployment = this.repository.resolve(id);
    if (deployment.repo !== repo || !Number.isSafeInteger(issue) || issue < 1 || !validIssueLabel(label)
      || label === '.' || label === '..' || (change !== 'add' && change !== 'remove')) throw new ReadError('unsafe_path');
    const endpoint = `repos/${deployment.repo}/issues/${issue}/labels`;
    const args = change === 'add'
      ? ['api', '--method', 'POST', endpoint, '-f', `labels[]=${label}`]
      : ['api', '--method', 'DELETE', `${endpoint}/${encodeURIComponent(label)}`];
    await this.operations.run('gh', args, 10000, { githubWrite: true });
  }
  async changeState(id: string, repo: string, issue: number, action: 'stop' | 'close' | 'reopen') {
    this.assertActive();
    const deployment = this.repository.resolve(id);
    if (deployment.repo !== repo || !Number.isSafeInteger(issue) || issue < 1 || !['stop', 'close', 'reopen'].includes(action)) throw new ReadError('unsafe_path');
    const endpoint = `repos/${deployment.repo}/issues/${issue}`;
    const args = action === 'reopen'
      ? ['api', '--method', 'PATCH', endpoint, '-f', 'state=open']
      : ['api', '--method', 'PATCH', endpoint, '-f', 'state=closed', '-f', action === 'stop' ? 'state_reason=not_planned' : 'state_reason=completed'];
    await this.operations.run('gh', args, 10000, { githubWrite: true });
  }
  async postAnswer(id: string, repo: string, issue: number, body: string) {
    this.assertActive();
    const deployment = this.repository.resolve(id);
    if (deployment.repo !== repo || !Number.isSafeInteger(issue) || issue < 1) throw new ReadError('unsafe_path');
    const endpoint = `repos/${deployment.repo}/issues/${issue}/comments`;
    const args = ['api', '--method', 'POST', endpoint, '-f', `body=${body}`];
    await this.operations.run('gh', args, 10000, { githubWrite: true });
  }
  async createIssue(id: string, repo: string, title: string, body: string, dispatch?: string) {
    this.assertActive();
    const deployment = this.repository.resolve(id);
    if (deployment.repo !== repo || (dispatch !== undefined && !validIssueLabel(dispatch))) throw new ReadError('unsafe_path');
    const endpoint = `repos/${deployment.repo}/issues`;
    const args = ['api', '--method', 'POST', endpoint, '-f', `title=${title}`, '-f', `body=${body}`];
    if (dispatch !== undefined) args.push('-f', `labels[]=${dispatch}`);
    return this.operations.run('gh', args, 10000, { githubWrite: true });
  }
  async milestones(id: string) {
    this.assertActive();
    const { repo } = this.repository.resolve(id);
    const endpoint = `repos/${repo}/milestones?state=open&per_page=100`;
    try {
      const output = await this.operations.run('gh', ['api', endpoint], 10000, { github: true });
      const rows = JSON.parse(output);
      if (Array.isArray(rows)) return rows.flatMap(row => milestoneTitle.safeParse(row?.title).data ?? []);
    } catch { /* Do not expose GitHub output. */ }
    throw new Error('github_unavailable');
  }
  async githubRepositories(repo?: string) {
    this.assertActive();
    if (repo !== undefined && !repositoryName.safeParse(repo).success) throw new ReadError('unsafe_path');
    const endpoint = repo ? `repos/${repo}` : 'user/repos?affiliation=owner,organization_member&sort=pushed&per_page=100';
    return this.operations.run('gh', ['api', endpoint], 10000, { github: true });
  }
  async origin(dir: string) {
    this.assertActive();
    return this.operations.run('git', ['-C', dir, 'remote', 'get-url', 'origin'], 10000);
  }
  async githubAccount(endpoint: 'user' | 'rate_limit', priority = false): Promise<string> {
    this.assertActive();
    if (endpoint !== 'user' && endpoint !== 'rate_limit') throw new ReadError('unsafe_path');
    return this.operations.run('gh', ['api', endpoint], 10000, { priority });
  }
  async unitEnvironment(unit: string, priority = false): Promise<string> {
    this.assertActive();
    if (!/^orbi(?:-[A-Za-z0-9_-]{1,80})?@[0-9]+\.service$/.test(unit)) throw new ReadError('unsafe_path');
    const args = ['--user', 'show', unit, '-p', 'WorkingDirectory', '-p', 'Environment'];
    return this.operations.run('systemctl', args, 10000, { fixedLocale: true, priority });
  }
  // uv installs bin/orbi as a symlink into the deployment's private tool tree.
  private async checkCli(binary: string, deployHome: string) {
    const target = await boundedOperation(() => realpath(binary), this.lifetime.signal);
    await boundedFile(deployHome, target, true, this.lifetime.signal);
    return target;
  }
  async jobEnvironment(action: 'suggest' | 'notify', { orbiCli, deployHome, configPath }: ValidatedDeployment) {
    await this.checkCli(orbiCli, deployHome);
    const bytes = await boundedOperation(lifetime => checkedFile(deployHome, resolve(deployHome, '.orbi/env'), false, lifetime, undefined, action), this.lifetime.signal);
    const assignments = environmentFile(bytes as Buffer);
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, ...assignments, ORBI_CONFIG: configPath };
    // The deployment sets this Python switch to 1. A line number containing
    // that digit is not a disclosure of the switch.
    if (assignments.PYTHONDONTWRITEBYTECODE === '1') delete assignments.PYTHONDONTWRITEBYTECODE;
    return { env, privateValues: Object.values(assignments).filter(Boolean) };
  }
  async orbiVersion(deployHome: string, priority = false): Promise<string> {
    this.assertActive();
    const binary = await this.checkCli(resolve(deployHome, '.orbi/bin/orbi'), deployHome);
    this.assertActive();
    return this.operations.run(binary, ['--version'], 10000, { orbi: { deployHome }, priority });
  }
  // Dedicated host-scoped inventory port: two fixed systemctl argv forms only.
  // It never resolves a deployment/config entry, so a name match can never
  // become a repository read capability. The caller passes the remaining
  // overall deadline; the systemctl child ceiling, byte cap and disposal apply.
  async hostInventory(operation: 'runtime' | 'installed', timeoutMs = 10000, priority = false): Promise<string> {
    this.assertActive();
    if (operation !== 'runtime' && operation !== 'installed') throw new ReadError('unsafe_path');
    const args = operation === 'runtime'
      ? ['--user', 'list-units', '--all', '--type=service,timer', '--plain', '--no-legend', '--no-pager', '--full', 'orbi*.service', 'orbi*.timer']
      : ['--user', 'list-unit-files', '--type=service,timer', '--no-legend', '--no-pager', '--full', 'orbi*.service', 'orbi*.timer'];
    // Fixed C locale and disabled colors keep the plain columns stable.
    return this.operations.run('systemctl', args, timeoutMs, { fixedLocale: true, priority, deadline: true });
  }
  async dispose() {
    this.disposed = true;
    this.lifetime.abort();
    await this.operations.dispose();
  }
}
