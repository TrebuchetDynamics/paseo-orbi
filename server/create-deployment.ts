import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { repositoryName, type Request } from '../shared/jobs';
import type { ConfigRepository, ValidatedDeployment } from './config';

export function selections(config: ConfigRepository) {
  const roots = new Map<string, number>();
  const models = new Map<string, NonNullable<ValidatedDeployment['pi']> & { key: string; count: number }>();
  const deployed = new Set<string>();
  for (const entry of config.catalog().entries) {
    deployed.add(entry.repo.toLowerCase());
    if (entry.status !== 'available') continue;
    const { pi, repoDir } = config.resolve(entry.id);
    const root = dirname(repoDir);
    roots.set(root, (roots.get(root) ?? 0) + 1);
    if (!pi) continue;
    const key = createHash('sha256').update(`${pi.provider}/${pi.model}/${pi.path}`).digest('hex').slice(0, 16);
    models.set(key, { ...pi, key, count: (models.get(key)?.count ?? 0) + 1 });
  }
  const root = [...roots].sort((a, b) => b[1] - a[1])[0]?.[0] ?? resolve(homedir(), 'git');
  return { root, models, deployed };
}

export async function candidates(config: ConfigRepository, modelsOnly = false) {
  let rows: unknown;
  try { rows = modelsOnly ? [] : JSON.parse(await config.ports.githubRepositories()); }
  catch { throw new Error('github_unavailable'); }
  if (!Array.isArray(rows)) throw new Error('github_unavailable');
  const { models, deployed } = selections(config);
  const repositories = rows.flatMap(row => {
    const name = repositoryName.safeParse(row?.full_name);
    if (!name.success || row.permissions?.push !== true) return [];
    return [{ nameWithOwner: name.data, pushedAt: z.iso.datetime().safeParse(row.pushed_at).data ?? null,
      deployed: deployed.has(name.data.toLowerCase()) }];
  });
  return { repositories, models: [...models.values()].sort((a, b) => b.count - a.count)
    .map(({ key, provider, model, count }) => ({ key, provider, model, count })) };
}

export async function checkout(config: ConfigRepository, dir: string, repo: string) {
  try {
    if (!(await lstat(dir)).isDirectory()) return 'conflict';
  } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'conflict'; }
  try {
    // Git otherwise walks up to a parent repository in a non-checkout folder.
    const marker = await lstat(resolve(dir, '.git'));
    if (!marker.isDirectory() && !marker.isFile()) return 'conflict';
    const url = (await config.ports.origin(dir)).replace(/\n$/, '').toLowerCase();
    const name = repo.toLowerCase();
    if ([`https://github.com/${name}`, `git@github.com:${name}`].some(base => url === base || url === `${base}.git`)) return 'match';
  } catch { /* Unverified origin. */ }
  return 'conflict';
}

export async function prepare(config: ConfigRepository, input: Extract<Request, { action: 'create' }>) {
  const { root, models, deployed } = selections(config);
  const { repo } = input;
  if (deployed.has(repo.toLowerCase())) return 'already_deployed';
  const pi = models.get(input.modelKey);
  if (!pi) return 'model_unavailable';
  const dir = resolve(root, repo.split('/')[1]);
  try {
    const row = JSON.parse(await config.ports.githubRepositories(repo));
    if (row?.permissions?.push !== true || (row.full_name && row.full_name.toLowerCase() !== repo.toLowerCase())) return 'push_required';
  } catch { return 'push_required'; }
  const state = await checkout(config, dir, repo);
  if (state === 'conflict') return 'checkout_conflict';
  return { dir, clone: state === 'absent', ...pi };
}
