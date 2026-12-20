import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixture } from './helpers/fixtures';
import { discover } from './helpers/discovery';
import { Jobs } from '../server/jobs';
import { jobsList } from '../shared/jobs';
import { jobText } from '../shared/copy';

const deploymentId = 'demo';
let f: Awaited<ReturnType<typeof fixture>>, jobs: Jobs, script: string;
beforeEach(async () => {
  f = await fixture();
  vi.stubEnv('HOME', f.root);
  script = `${f.root}/skills/orbi/scripts/orbi_control.py`;
  await mkdir(`${f.root}/.claude/plugins`, { recursive: true });
  await mkdir(`${f.root}/skills/orbi/scripts`, { recursive: true });
  await writeFile(`${f.root}/.claude/plugins/installed_plugins.json`, JSON.stringify({ plugins: { 'kit@kit': [{ installPath: f.root }] } }));
  jobs = new Jobs(await discover(f.entry));
});
afterEach(async () => { jobs.shutdown(); vi.unstubAllEnvs(); await f.cleanup(); });
async function finish() {
  await vi.waitFor(() => expect(jobs.list()[0].state).not.toBe('running'));
  expect(JSON.stringify(jobs.list())).not.toContain('secret');
  return jobsList.output.parse(jobs.list())[0];
}
it('projects health without paths, verdict prose or reasons', async () => {
  await writeFile(script, `import sys,time
assert sys.argv[1:] == ['health','--repo-dir','${f.repoDir}','--config','${f.configPath}','--json']
time.sleep(.1)
print('{"action":"health","state":"attention","data":{"version":"0.7.93","doctor":{"state":"failed","verdict":"available","failed":["timer"],"reason":"secret"},"prerequisites":{"state":"failed","failed":["gh_auth"]},"host_load":{"state":"ok","load_1m":3.5,"cpus":24},"engine":"/secret"}}')`);
  await jobs.act({ deploymentId, action: 'health' });
  expect(await jobs.act({ action: 'prune' })).toEqual({ refused: 'busy' });
  const text = jobText(await finish());
  expect(text).toContain("Needs attention: a worker timer isn't enabled.");
  expect(text).toContain("GitHub CLI isn't logged in.");
  expect(text).toContain('Host load 3.5 on 24 CPUs');
  expect(text).toContain('0.7.93');
});
it('requires a nonempty, single-use host preview and reports actual removals', async () => {
  await writeFile(script, `import sys,time,json
args = sys.argv[1:]
assert args in [['prune','--json'],['prune','--apply','--json']]
preview = '--apply' not in args
time.sleep(.1)
print(json.dumps(dict(action='prune',dry_run=preview,candidates=[dict(prefix='orbi-demo',config='/secret',reason='repo_missing',units=['/secret'])],removed=[],worktrees=[dict(repo='Acme/app',candidates=[dict(issue=i,path='/secret') for i in [1,2]],removed=[] if preview else [dict(path='/secret')])])) )`);
  const apply = { action: 'prune', previewId: 'job-1' } as const;
  expect(await jobs.act(apply)).toEqual({ refused: 'prune_target_changed' });
  await jobs.act({ action: 'prune' });
  expect(await jobs.act({ action: 'update_all' })).toEqual({ refused: 'busy' });
  expect(await jobs.act({ deploymentId, action: 'health' })).toEqual({ refused: 'busy' });
  expect((await finish()).candidates).toEqual([{ kind: 'unit_template', name: 'orbi-demo', reason: 'repo_missing' },
    { kind: 'worktree', name: 'Acme/app#1' }, { kind: 'worktree', name: 'Acme/app#2' }]);
  await jobs.act(apply);
  const result = await finish();
  expect(result.removed).toEqual({ units: 0, worktrees: 1 });
  expect(jobText(result)).toBe('Removed: 1 worktree, 0 unit files.');
  expect(await jobs.act(apply)).toEqual({ refused: 'prune_target_changed' });
});
it('refuses an empty preview and asks for another preview when the helper detects drift', async () => {
  await writeFile(script, `print('{"action":"prune","dry_run":true,"candidates":[],"worktrees":[]}')`);
  await jobs.act({ action: 'prune' });
  const empty = await finish();
  expect(jobText(empty)).toBe('Nothing to clean up');
  expect(await jobs.act({ action: 'prune', previewId: empty.id })).toEqual({ refused: 'prune_target_changed' });
  await writeFile(script, `import sys
if sys.argv[1:] == ['prune','--json']:
    print('{"action":"prune","dry_run":true,"candidates":[{"prefix":"orbi-demo","reason":"config_missing"}],"worktrees":[]}')
elif sys.argv[1:] == ['prune','--apply','--json']:
    print('{"action":"prune","error":{"code":"prune_target_changed","message":"/secret","mutated":true},"removed":["/secret"]}')
    sys.exit(1)`);
  await jobs.act({ action: 'prune' });
  const preview = await finish();
  expect(jobText(preview)).toContain('Configuration missing');
  await jobs.act({ action: 'prune', previewId: preview.id });
  const partial = await finish();
  expect(partial).toMatchObject({ state: 'failed', mutated: true, removed: { units: 1, worktrees: 0 } });
  expect(jobText(partial)).toBe('Removed 1 unit file before cleanup stopped. Things changed since the preview. Preview again.');
});
it.each([0, 1])('sends with deployment env and exact notify argv (exit %i)', async code => {
  const cli = `${f.deployHome}/.orbi/bin/orbi`;
  await mkdir(`${f.deployHome}/.orbi/bin`, { recursive: true });
  await writeFile(`${f.deployHome}/.orbi/env`, 'TOKEN="secret key"');
  await writeFile(cli, `#!/usr/bin/python3
import os,sys
if sys.argv != ['${cli}','notify','test','--config','${f.configPath}'] or os.getenv('TOKEN') != 'secret key' or os.getenv('ORBI_CONFIG') != '${f.configPath}': sys.exit(9)
print(os.getenv('TOKEN'))
sys.exit(${code})`, { mode: 0o755 });
  await jobs.act({ deploymentId, action: 'notify' });
  expect(jobText(await finish())).toBe(code ? "Couldn't send (exit_1). Check the chat settings in orbi.toml." : 'Test message sent');
});
