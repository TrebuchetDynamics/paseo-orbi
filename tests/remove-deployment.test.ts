import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { Jobs } from '../server/jobs';
import { jobText } from '../shared/copy';
import { deploymentsAct, jobsList } from '../shared/jobs';
import { fixture } from './helpers/fixtures';
import { discover } from './helpers/discovery';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, stat: vi.fn(fs.stat) };
});

const deploymentId = 'luma-62833c13', prefix = `orbi-${deploymentId}`;
const runner = `${prefix}@1.timer`, insights = `${prefix}-insights@1.timer`;
const names = ['@.service', '@.service.d', '@.timer', '@1.timer', '-insights@.service', '-insights@.timer'].map(s => prefix + s);
let f: Awaited<ReturnType<typeof fixture>>, config: Awaited<ReturnType<typeof discover>>, jobs: Jobs;
let units: string, state: string, home: string, script: string;
const log = () => readFile(`${f.root}/calls`, 'utf8');
beforeEach(async () => {
  f = await fixture();
  vi.stubEnv('HOME', f.root);
  vi.stubEnv('PATH', `${f.root}:${process.env.PATH}`);
  units = `${f.root}/.config/systemd/user`;
  state = `${f.root}/.local/state`;
  home = `${f.root}/.local/share/${prefix}`;
  for (const dir of [state, home, `${units}/timers.target.wants`, `${f.root}/.claude/plugins`, `${f.root}/skills/orbi/scripts`]) await mkdir(dir, { recursive: true });
  for (const name of names) {
    if (name.endsWith('.d')) await mkdir(`${units}/${name}`);
    else await writeFile(`${units}/${name}`, name);
  }
  await symlink(`../${runner}`, `${units}/timers.target.wants/${runner}`);
  await writeFile(`${units}/timers.target.wants/${insights}`, 'not a link');
  await writeFile(`${units}/${prefix}2@.service`, 'other');
  await writeFile(f.configPath, f.toml.replace(f.deployHome, home).replace('"demo"', `"${deploymentId}"`));
  await writeFile(`${f.root}/.claude/plugins/installed_plugins.json`, JSON.stringify({ plugins: { 'kit@kit': [{ installPath: f.root }] } }));
  script = `${f.root}/skills/orbi/scripts/orbi_control.py`;
  await writeFile(script, `import sys
assert sys.argv[1:] == ['stop','--repo-dir','${f.repoDir}','--config','${f.configPath}','--json']
open('${f.root}/calls','a').write('stop\\n')
print('{"action":"stop","status":"stopped","disabled_timers":["${runner}"]}')`);
  await writeFile(`${f.root}/systemctl`, `#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$2" in
list-units) if test -f "$HOME/active"; then echo '${prefix}-insights@1.service loaded active running'; fi;;
list-unit-files) echo '${runner} enabled'; echo '${insights} enabled'; echo '${prefix}2-insights@1.timer enabled';;
is-enabled) echo enabled;;
daemon-reload) test ! -d '${home}';;
esac`, { mode: 0o755 });
  config = await discover({ ...f.entry, deployHome: home, id: deploymentId });
  vi.mocked(config.ports.hostInventory).mockImplementation(async () => existsSync(`${units}/${names[0]}`) ? `${names[0]} enabled` : '');
  jobs = new Jobs(config);
});
afterEach(async () => { jobs?.shutdown(); vi.unstubAllEnvs(); await f.cleanup(); });
const remove = () => jobs.act(deploymentsAct.input.parse({ action: 'remove', deploymentId }));
async function finish() {
  await vi.waitFor(() => expect(jobs.list()[0]?.endedAt).toBeTruthy());
  return jobsList.output.parse(jobs.list())[0];
}
it('stops, archives just this family and its wants links, reloads and rediscovers', async () => {
  expect(await remove()).toHaveProperty('jobId');
  expect(await remove()).toEqual({ refused: 'busy' });
  expect(jobText(await finish())).toBe('Removed. The archive can restore it.');
  expect((await log()).trim().split('\n')).toEqual([
    expect.stringContaining(`--user list-units ${prefix}-insights@*.service --state=active,activating`),
    expect.stringContaining(`--user list-unit-files ${prefix}* --plain`), 'stop',
    `--user disable --now ${insights}`, '--user daemon-reload', `--user reset-failed ${prefix}@* ${prefix}-insights@*`,
  ]);
  const [dir] = await readdir(state);
  expect(dir).toMatch(/^orbi-removed-\d{8}-\d{6}-luma-62833c13$/);
  const archive = `${state}/${dir}`, saved = `${archive}/.config/systemd/user`;
  expect((await readFile(`${archive}/enabled-timers.txt`, 'utf8')).trim().split('\n').sort()).toEqual([insights, runner]);
  expect((await readdir(saved)).sort()).toEqual([...names, 'timers.target.wants'].sort());
  expect(await readlink(`${saved}/timers.target.wants/${runner}`)).toBe(`../${runner}`);
  expect(await readdir(`${units}/timers.target.wants`)).toEqual([insights]);
  expect(await readdir(units)).toContain(`${prefix}2@.service`);
  expect(await readdir(`${archive}/.local/share`)).toEqual([prefix]);
  expect(existsSync(f.repoDir)).toBe(true);
  expect(config.catalog().entries).toEqual([]);
});
it.each(['checkout_inside_deploy_home', 'cross_device', 'insights_running', 'stop_unverified'])('leaves the setup intact: %s', async reason => {
  if (reason === 'checkout_inside_deploy_home') {
    await writeFile(f.configPath, (await readFile(f.configPath, 'utf8')).replace(f.repoDir, home));
    await config.refresh();
  } else if (reason === 'cross_device') {
    const original = await stat(home);
    vi.mocked(stat).mockResolvedValueOnce(original).mockResolvedValueOnce(Object.assign(await stat(state), { dev: original.dev + 1 }));
  } else if (reason === 'insights_running') await writeFile(`${f.root}/active`, '');
  else await writeFile(script, `print('{"action":"stop","error":{"code":"stop_unverified","mutated":false}}')\nexit(1)`);
  expect(await remove()).toHaveProperty('jobId');
  const job = await finish();
  expect(job.reason).toBe(reason);
  if (reason === 'stop_unverified') expect(jobText(job)).toBe("Couldn't remove: stopping didn't finish (stop_unverified).");
  expect(await log().catch(() => '')).not.toMatch(/stop|disable|reload|reset/);
  // Only a stop that changed nothing leaves a record, and it is blank.
  const record = `orbi-removing-${deploymentId}.txt`;
  expect(await readdir(state)).toEqual(reason === 'stop_unverified' ? [record] : []);
  if (reason === 'stop_unverified') expect(await readFile(`${state}/${record}`, 'utf8')).toBe('');
  expect(existsSync(home)).toBe(true);
  expect(await readdir(units)).toContain(names[0]);
});

it('does not record timers that stop reports but were not enabled', async () => {
  await writeFile(script, `print('{"action":"stop","status":"stopped","disabled_timers":["${prefix}@2.timer","${prefix}-insights@2.timer"]}')`);
  await remove();
  expect((await finish()).state).toBe('succeeded');
  const [dir] = await readdir(state);
  expect(await readFile(`${state}/${dir}/enabled-timers.txt`, 'utf8')).toBe(`${runner}\n${insights}\n`);
  expect(await log()).not.toContain('insights@2.timer');
});

it('fails closed when systemctl cannot verify insights activity', async () => {
  await writeFile(`${f.root}/systemctl`, '#!/bin/sh\nexit 1');
  await remove();
  expect((await finish()).state).toBe('failed');
  expect(existsSync(`${f.root}/calls`)).toBe(false);
  expect(await readdir(state)).toEqual([]);
});

it('records and disables enabled template instances omitted by list-unit-files', async () => {
  const instance = `${prefix}-insights@2.timer`;
  await symlink(`../${prefix}-insights@.timer`, `${units}/timers.target.wants/${instance}`);
  await remove();
  expect((await finish()).state).toBe('succeeded');
  expect(await log()).toContain(`--user is-enabled ${instance}\nstop\n`);
  expect(await log()).toContain(`--user disable --now ${instance}`);
  const [dir] = await readdir(state);
  expect(await readFile(`${state}/${dir}/enabled-timers.txt`, 'utf8')).toContain(`${instance}\n`);
});

it('removes an already stopped deployment with no enabled timers', async () => {
  await rm(`${units}/timers.target.wants/${runner}`);
  await writeFile(script, `print('{"action":"stop","status":"stopped","disabled_timers":["${runner}","${prefix}@2.timer"]}')`);
  // Like systemd 255: a state filter that matches nothing exits 1.
  await writeFile(`${f.root}/systemctl`, `#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$*" in
*list-unit-files*--state=*) exit 1;;
*list-unit-files*) echo '${prefix}@.timer disabled enabled'; echo '${runner} disabled enabled';;
esac`, { mode: 0o755 });
  await remove();
  expect(await finish()).toMatchObject({ state: 'succeeded', reason: null });
  const [dir] = await readdir(state);
  expect(await readFile(`${state}/${dir}/enabled-timers.txt`, 'utf8')).toBe('');
  expect(existsSync(home)).toBe(false);
  expect(await log()).not.toContain('disable --now');
});

it('keeps the original timers when retrying a removal that failed after disabling them', async () => {
  const record = `${state}/orbi-removing-${deploymentId}.txt`;
  // Disabling works once: a retry must not disable timers that are already off.
  await writeFile(`${f.root}/systemctl`, `#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$2" in
list-unit-files) if test -f "$HOME/off"; then echo '${runner} disabled'; else echo '${runner} enabled'; echo '${insights} enabled'; fi;;
disable) test ! -f "$HOME/off" || exit 1; touch "$HOME/off"; rm -f '${units}/timers.target.wants/${runner}'; test ! -f "$HOME/broken";;
esac`, { mode: 0o755 });
  await writeFile(`${f.root}/broken`, '');
  await remove();
  expect(await finish()).toMatchObject({ state: 'failed', reason: 'archive_failed', mutated: true });
  expect(await readFile(record, 'utf8')).toBe(`${runner}\n${insights}\n`);
  await rm(`${f.root}/broken`);
  await config.refresh();
  expect(await remove()).toHaveProperty('jobId');
  expect((await finish()).state).toBe('succeeded');
  const [dir, ...rest] = await readdir(state);
  expect(rest).toEqual([]);
  expect((await readFile(`${state}/${dir}/enabled-timers.txt`, 'utf8')).trim().split('\n').sort()).toEqual([insights, runner]);
});

it('stops nothing when the timer record cannot be saved', async () => {
  await mkdir(`${state}/orbi-removing-${deploymentId}.txt`);
  await remove();
  const job = await finish();
  expect(job).toMatchObject({ state: 'failed', reason: 'record_failed', mutated: false });
  expect(jobText(job)).toContain('Nothing was stopped.');
  expect(await log()).not.toMatch(/^stop$|disable --now/m);
  expect(existsSync(home)).toBe(true);
});
