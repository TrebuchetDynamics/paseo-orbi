import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { ValidatedDeployment } from './config';
import type { Run } from './jobs';

// A new user may not have a state directory yet. Check the filesystem it would
// be on without creating it, so an early refusal leaves nothing behind.
async function device(path: string): Promise<number> {
  try { return (await stat(path)).dev; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error;
    return device(dirname(path));
  }
}

export async function removeDeployment({ id, unitName, repoDir, deployHome, configPath }: ValidatedDeployment,
  script: string, run: Run, running: () => boolean) {
  const failure = (reason: string, mutated = false) => ({ reason, mutated, status: null });
  const prefix = unitName === null ? 'orbi' : `orbi-${unitName}`;
  const family = (name: string) => name.startsWith(`${prefix}@`) || name.startsWith(`${prefix}-insights@`);
  const timer = (name: unknown): name is string => typeof name === 'string' && family(name) && /@[^@/\s]+\.timer$/.test(name);
  const state = join(homedir(), '.local/state');
  const units = join(homedir(), '.config/systemd/user');
  const ctl = async (args: string[]) => {
    const { code, stdout } = await run('remove', args);
    if (code !== 0) throw new Error();
    return stdout;
  };
  const flags = ['--plain', '--no-legend', '--no-pager', '--full'];
  const repo = await realpath(repoDir), home = await realpath(deployHome);
  if (repo === home || repo.startsWith(`${home}/`) || home === '/') return failure('checkout_inside_deploy_home');
  if (home !== deployHome || repo !== repoDir) return failure('deployment_unavailable');
  const original = await stat(home);
  if (original.dev !== await device(state)) return failure('cross_device');
  // Insights runs as Type=oneshot, which stays activating while doing work.
  const active = await ctl(['--user', 'list-units', `${prefix}-insights@*.service`, '--state=active,activating', ...flags]);
  if (active.trim()) return failure('insights_running');
  // Filter here: with --state=enabled, systemctl exits 1 when nothing matches,
  // which would make an already stopped deployment impossible to remove.
  const files = await ctl(['--user', 'list-unit-files', `${prefix}*`, ...flags]);
  const timers = new Set(files.split('\n').map(line => line.trim().split(/\s+/))
    .filter(([, state]) => state === 'enabled').map(([name]) => name).filter(timer));
  // list-unit-files reports a template as indirect, omitting enabled
  // instances that have only a timers.target.wants link and no unit file.
  const wants = await readdir(join(units, 'timers.target.wants'), { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const { name } of wants.filter(entry => entry.isSymbolicLink())) {
    if (!timer(name) || timers.has(name)) continue;
    const check = await run('remove', ['--user', 'is-enabled', name]);
    if (check.code === 0 && check.stdout.trim() === 'enabled') timers.add(name);
    else if (check.stdout.trim() !== 'disabled') return failure('process_failed');
  }
  // Only these still need disabling; a retry may have archived recorded units.
  const live = [...timers];
  // Save what is enabled before stopping anything. The record outlives a failed
  // removal, so a retry still knows the timers the first attempt disabled.
  const record = join(state, `orbi-removing-${id}.txt`);
  const list = () => [...timers].map(name => `${name}\n`).join('');
  let saved = '';
  try {
    saved = await readFile(record, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    for (const name of saved.split('\n')) if (timer(name)) timers.add(name);
    await mkdir(state, { recursive: true });
    await writeFile(`${record}.tmp`, list(), { mode: 0o600 });
    await rename(`${record}.tmp`, record);
  } catch { return failure('record_failed'); }
  const { code, stdout } = await run('stop', ['-B', script, 'stop', '--repo-dir', repoDir, '--config', configPath, '--json'], repoDir);
  let doc;
  try { doc = JSON.parse(stdout); } catch { return failure('stop_unverified'); }
  if (code !== 0 || doc?.action !== 'stop' || doc.status !== 'stopped' || doc.error) {
    const reason = doc?.error?.code;
    // Nothing changed, so blank the record: a later attempt reads the timers afresh.
    if (!saved && doc?.error?.mutated === false) await writeFile(record, '');
    return failure(typeof reason === 'string' && /^[a-z_]{1,64}$/.test(reason) ? reason : 'stop_unverified', doc?.error?.mutated === true);
  }
  try {
    for (const name of live) if (name.startsWith(`${prefix}-insights@`)) {
      await ctl(['--user', 'disable', '--now', name]);
    }
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    const archive = join(state, `orbi-removed-${stamp}-${id}`);
    const savedUnits = join(archive, '.config/systemd/user');
    const share = join(archive, '.local/share');
    const current = await stat(home);
    if (!running() || current.dev !== original.dev || current.ino !== original.ino) return failure('deployment_unavailable', true);
    await mkdir(archive, { mode: 0o700 });
    await writeFile(join(archive, 'enabled-timers.txt'), list());
    await mkdir(savedUnits, { recursive: true });
    await mkdir(share, { recursive: true });
    for (const entry of await readdir(units, { withFileTypes: true })) {
      if (!running()) return failure('interrupted', true);
      const from = join(units, entry.name), to = join(savedUnits, entry.name);
      if (family(entry.name)) await rename(from, to);
      else if (entry.isDirectory() && entry.name.endsWith('.wants')) {
        for (const link of await readdir(from, { withFileTypes: true })) {
          if (!link.isSymbolicLink() || !family(link.name)) continue;
          await mkdir(to, { recursive: true });
          await rename(join(from, link.name), join(to, link.name));
        }
      }
    }
    if (!running()) return failure('interrupted', true);
    await rename(home, join(share, basename(home)));
    await rename(record, join(archive, 'enabled-timers.txt'));
  } catch { return failure('archive_failed', true); }
  try {
    await ctl(['--user', 'daemon-reload']);
    await ctl(['--user', 'reset-failed', `${prefix}@*`, `${prefix}-insights@*`]);
  } catch { return failure('reload_failed', true); }
  return { status: null, reason: null, mutated: true };
}
