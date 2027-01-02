import { basename, dirname, isAbsolute, normalize, resolve } from 'node:path';
import { parse } from 'smol-toml';
import { createHash } from 'node:crypto';
import { installedHelper } from './jobs';
import { githubLogin } from './github-account';
import { associate, createServiceInventory } from './service-inventory';
import type { InventoryGroup } from '../shared/services';
import { DeploymentId, type DeploymentCatalog, type Problem } from '../shared/common';
import { absolutePath, boundedDirectory, ReadPorts, readBytes, ReadError } from './read-ports';
import { contractFacts } from './contract-facts';
import { modelId, providerId, repositoryName } from '../shared/jobs';

function piSelection(toml: Record<string, unknown>, base: string) {
  const provider = providerId.safeParse(toml.pi_provider), model = modelId.safeParse(toml.pi_model);
  if (!provider.success || !model.success) return;
  const thinking = typeof toml.pi_thinking === 'string' && /^(off|minimal|low|medium|high|xhigh|max)$/.test(toml.pi_thinking)
    ? toml.pi_thinking : undefined;
  try { return { thinking, provider: provider.data, model: model.data, path: tomlPath(toml.pi_providers, base) }; }
  catch { return; } // Missing provider metadata must not hide an existing deployment.
}
// Display-only association candidate for the host service inventory. A claim is
// recorded only for available deployments. Read authority still requires resolve().
export type UnitFamilyClaim = Readonly<{
  id: string; unitName: string | null;
}>;
export type ValidatedDeployment = Readonly<{
  id: string; repo: string; orbiCli: string; configPath: string; repoDir: string; deployHome: string;
  pi?: ReturnType<typeof piSelection>;
  adapter: string; unitName: string | null; capacity: number; trustedPublisherLogins: readonly string[];
  worktreeRetainHours: number; keepFailedWorktrees: boolean; labels: Readonly<Record<string, string>>;
  workspaceShortcut: ShortcutDescriptor | null; shortcutProblem: Problem | null;
}>;
const problem = (code: Problem['code'], source: Problem['source'] = 'config'): Problem => ({ source, code });
// One operator-designated shortcut: a canonical absolute parent directory and a
// single leaf basename. The target is never part of this descriptor.
export type ShortcutDescriptor = Readonly<{ directory: string; name: string }>;
// Basename bound: 1-128 ASCII characters, alphanumeric first, then alphanumeric/dot/
// underscore/hyphen. No separators, controls, leading dot/dash or dot segment fits.
const shortcutName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DIRECTORY_LIMIT = 4096;
const COMPONENT_LIMIT = 64;
// Syntactic validation only: nothing is touched or resolved here. The configured
// directory is a dedicated canonical parent, never '/' and never a dot segment.
export function shortcutDescriptor(value: unknown): ShortcutDescriptor | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).sort().join(',') !== 'directory,name') return null;
  const { directory, name } = raw;
  if (typeof directory !== 'string' || typeof name !== 'string') return null;
  if (!isAbsolute(directory) || normalize(directory) !== directory || directory === '/') return null;
  if (/[\x00-\x1f\x7f]/.test(directory) || Buffer.byteLength(directory, 'utf8') > DIRECTORY_LIMIT) return null;
  const components = directory.slice(1).split('/');
  if (components.length > COMPONENT_LIMIT) return null;
  if (components.some(component => !component || component === '.' || component === '..')) return null;
  if (!shortcutName.test(name)) return null;
  return Object.freeze({ directory, name });
}
function tomlPath(value: unknown, base: string) {
  if (typeof value !== 'string' || !value || /[$~\x00-\x1f\x7f]/.test(value)) throw new Error('config_mismatch');
  return resolve(base, value);
}

// systemctl prints Environment as individually quoted, C-escaped words. Ignore
// every other assignment: environment values must never enter a public snapshot.
function configLocation(output: string): string | null {
  const env = output.match(/^Environment=(.*)$/m)?.[1] ?? '';
  const words = env.match(/(?:[^\s'"\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g) ?? [];
  for (const word of words) {
    const value = word.replace(/\\(x[\da-fA-F]{2}|[0-7]{3}|.)|['"]/g, (_, escape?: string) => {
      if (!escape) return '';
      if (escape.length === 3) return String.fromCharCode(escape.startsWith('x') ? parseInt(escape.slice(1), 16) : parseInt(escape, 8));
      return ({ s: ' ', n: '\n', t: '\t', r: '\r' } as Record<string, string>)[escape] ?? escape;
    });
    if (value.startsWith('ORBI_CONFIG=/')) return value.slice('ORBI_CONFIG='.length);
  }
  const cwd = output.match(/^WorkingDirectory=(\/.*)$/m)?.[1];
  return cwd && absolutePath(cwd) ? resolve(cwd, 'orbi.toml') : null;
}
function instance(group: InventoryGroup) {
  const slots = group.units.flatMap(unit => {
    const slot = unit.id.match(/@(\d+)\.service$/)?.[1];
    return !unit.auxiliary && unit.runtime?.loadState === 'loaded' && slot ? [slot] : [];
  });
  return `${group.label}@${slots.sort((a, b) => Number(a) - Number(b))[0] ?? '1'}.service`;
}

type GroupSetup = { entryId: string | null; label: string; repo: string | null; setup: 'ok' | 'invalid' | 'missing' };

export class ConfigRepository {
  readonly ports = new ReadPorts(this);
  private readonly inventory;
  private view: DeploymentCatalog = { state: 'unconfigured', entries: [], problems: [] };
  private deployments = new Map<string, ValidatedDeployment>();
  private missing = new Set<string>();
  private setups = new Map<string, GroupSetup>();
  private readonly versions = new Map<string, { version: string; expires: number }>();
  private boardFreshUntil = 0;
  private nextRead = 0;
  private pending?: Promise<void>;
  constructor(private readonly signal?: AbortSignal) {
    this.inventory = createServiceInventory({ enabled: true, claims: () => [], port: this.ports, signal });
  }
  invalidate() {
    this.versions.clear();
    this.boardFreshUntil = 0;
    this.nextRead = 0;
    this.inventory.invalidate();
  }
  refresh(manual = true): Promise<void> {
    if (this.pending) {
      // A job may have ended during discovery. Do not reuse that pre-action pass.
      return this.nextRead === 0 ? this.pending.then(() => this.refresh(false)) : this.pending;
    }
    if (!manual && this.ports.clock().getTime() < this.nextRead) return Promise.resolve();
    this.inventory.invalidate();
    this.nextRead = this.ports.clock().getTime() + 60_000;
    this.pending = this.discover(manual).then(() => {
      // Board reads reuse a full minute after publication, even on a slow host.
      if (this.nextRead !== 0) this.boardFreshUntil = this.ports.clock().getTime() + 60_000;
    }).finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  async board(manual = false) {
    if (manual || !this.boardFreshUntil) await this.refresh(manual);
    else if (this.ports.clock().getTime() >= this.boardFreshUntil) {
      void this.refresh(false).catch(() => { this.view = { ...this.view, problems: [problem('refresh_failed')] }; });
    }
    const inventory = await this.inventory({ manualRefresh: manual });
    return { inventory, setups: this.setups, deployments: this.deployments, problems: this.view.problems };
  }
  async services(manual = false) {
    await this.refresh(manual);
    // The cached rows may predate discovery. Bind them to the current snapshot.
    const snapshot = await this.inventory({ manualRefresh: manual });
    const claims = this.unitClaims();
    return { ...snapshot, groups: snapshot.groups.map(group => ({ ...group,
      ...associate(group.label, group.kind, claims), notSetUp: this.missing.has(group.label),
    })) };
  }
  private async version(deployHome: string, manual: boolean) {
    const cached = this.versions.get(deployHome);
    if (cached && this.ports.clock().getTime() < cached.expires) return cached.version;
    const output = await this.ports.orbiVersion(deployHome, manual).catch(() => '');
    const version = output.match(/\b(\d+\.\d+\.\d+)\b/)?.[1];
    if (!version) return cached?.version ?? 'unknown';
    // invalidate() leaves nextRead at zero until this discovery pass settles.
    if (this.nextRead !== 0) this.versions.set(deployHome, { version, expires: this.ports.clock().getTime() + 600_000 });
    return version;
  }
  private async discover(manual: boolean) {
    const snapshot = await this.inventory({ manualRefresh: manual });
    // A queue timeout during concurrent polling is not evidence
    // of removal or a missing TOML. Keep the last complete association snapshot.
    const busy = () => {
      this.view = { ...this.view, problems: [problem('refresh_failed', 'systemd'), problem('process_limit', 'systemd')] };
    };
    if (snapshot.problems.some(p => p.code === 'process_limit')) return busy();
    const families = snapshot.groups.filter(group => group.kind === 'runner-family');
    const catalog: DeploymentCatalog = { state: 'unconfigured', entries: [], problems: [] };
    const valid = new Map<string, ValidatedDeployment>();
    const missing = new Set<string>();
    const entries = new Map<string, DeploymentCatalog['entries'][number]>();
    const helperInstalled = families.length > 0 && await installedHelper() !== null;
    const byHome = new Map<string, { entry: DeploymentCatalog['entries'][number]; deployment: Omit<ValidatedDeployment, 'adapter'> }[]>();
    const login = families.length ? await githubLogin() : null;
    const trustedPublisherLogins = Object.freeze(login ? [login] : []);
    if (snapshot.state === 'unavailable' || (snapshot.state === 'partial' && !families.length)) {
      catalog.state = 'invalid'; catalog.problems.push(problem('process_failed', 'systemd'));
    }
    for (const group of families) {
      if (this.signal?.aborted) return;
      let configPath: string, text: string;
      try {
        const path = configLocation(await this.ports.unitEnvironment(instance(group), manual));
        if (!path || !absolutePath(path)) { missing.add(group.label); continue; }
        configPath = path;
        text = (await readBytes(dirname(path), path, this.signal)).toString('utf8');
      } catch (error) {
        if (error instanceof ReadError && error.code === 'process_limit') return busy();
        missing.add(group.label); continue;
      }
      if (catalog.entries.length === 32) {
        catalog.state = 'invalid'; catalog.entries = []; byHome.clear(); entries.clear();
        catalog.problems.push(problem('too_many_deployments')); break;
      }
      catalog.state = 'configured';
      const fallback = 'd-' + createHash('sha256').update(configPath).digest('hex').slice(0, 12);
      const safe: DeploymentCatalog['entries'][number] = { id: fallback, label: group.label, repo: '',
        status: 'invalid_config', problems: [], adapter: 'orbi-unknown', capacity: null, helperInstalled };
      catalog.entries.push(safe);
      entries.set(group.label, safe);
      try {
        const toml = parse(text), base = dirname(configPath);
        const repoDir = tomlPath(toml.repo_dir ?? '.', base);
        const deployHome = tomlPath(toml.deploy_home ?? repoDir, base);
        const unitName = toml.unit_name ?? null;
        if (unitName !== null && (typeof unitName !== 'string' || `orbi-${unitName}` !== group.label)) throw new Error();
        const id = (unitName ?? basename(deployHome).replace(/^orbi-/, '')).toLowerCase();
        safe.id = DeploymentId.safeParse(id).success ? id : fallback;
        if (!Array.isArray(toml.source_repos) || toml.source_repos.length !== 1) {
          safe.problems.push(problem('multiple_repositories')); continue;
        }
        const repo = toml.source_repos[0];
        if (typeof repo !== 'string' || !repositoryName.safeParse(repo).success) throw new Error();
        safe.repo = repo; safe.label = repo.split('/')[1];
        const capacity = toml.max_concurrency ?? 1;
        const worktreeRetainHours = toml.worktree_retain_hours ?? 72;
        const keepFailedWorktrees = toml.keep_failed_worktrees ?? true;
        if (typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity < 1 || capacity > 5
          || typeof worktreeRetainHours !== 'number' || !Number.isFinite(worktreeRetainHours) || worktreeRetainHours <= 0
          || typeof keepFailedWorktrees !== 'boolean') throw new Error();
        await boundedDirectory(repoDir, this.signal); await boundedDirectory(deployHome, this.signal);
        const labels = await contractFacts(base, this.signal);
        if (!labels.ok) { safe.problems.push(problem(labels.code, 'labels')); continue; }
        safe.status = 'available';
        safe.capacity = capacity;
        const candidates = byHome.get(deployHome) ?? [];
        candidates.push({ entry: safe, deployment: { id: safe.id, repo, pi: piSelection(toml, base), configPath, repoDir, deployHome,
          orbiCli: resolve(deployHome, '.orbi/bin/orbi'), labels: labels.labels,
          unitName: group.label === 'orbi' ? null : group.label.slice(5), capacity, trustedPublisherLogins,
          worktreeRetainHours, keepFailedWorktrees, workspaceShortcut: null, shortcutProblem: null } });
        byHome.set(deployHome, candidates);
      } catch (error) { safe.problems.push(problem(error instanceof ReadError ? error.code : 'config_mismatch')); }
    }
    // Workers share the iterator so each home is checked once, even on failure.
    const homes = byHome.entries();
    await Promise.all(Array.from({ length: Math.min(4, byHome.size) }, async () => {
      for (const [home, candidates] of homes) {
        if (this.signal?.aborted) return;
        const version = await this.version(home, manual);
        for (const { entry, deployment } of candidates) {
          entry.adapter = `orbi-${version}`;
          if (version === 'unknown') entry.problems.push(problem('adapter_unknown'));
          valid.set(entry.id, Object.freeze({ ...deployment, adapter: entry.adapter }));
        }
      }
    }));
    if (this.signal?.aborted) return;
    for (const entry of catalog.entries) {
      if (catalog.entries.some(other => other !== entry && (other.id === entry.id || (entry.repo && other.repo.toLowerCase() === entry.repo.toLowerCase())))) {
        valid.delete(entry.id); entry.status = 'invalid_config'; entry.problems.unshift(problem('duplicate_deployment'));
      }
    }
    const setups = new Map<string, GroupSetup>();
    if (catalog.state !== 'invalid') {
      for (const label of missing) setups.set(label, { entryId: null, label, repo: null, setup: 'missing' });
    }
    for (const [group, entry] of entries) {
      setups.set(group, { entryId: entry.id, label: entry.label, repo: entry.repo || null,
        setup: entry.status === 'available' ? 'ok' : 'invalid' });
    }
    // Publish only after the entire pass, including duplicate detection.
    this.view = catalog;
    this.deployments = valid;
    this.missing = missing;
    this.setups = setups;
  }
  catalog(): DeploymentCatalog { return structuredClone(this.view); }
  unitClaims(): readonly UnitFamilyClaim[] { return [...this.deployments.values()].map(({ id, unitName }) => ({ id, unitName })); }
  resolve(id: string): ValidatedDeployment {
    const deployment = this.deployments.get(id);
    if (!deployment) throw new Error('deployment_unavailable');
    return deployment;
  }
}
