import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fixture } from './helpers/fixtures';
import { discover } from './helpers/discovery';
import { Jobs } from '../server/jobs';
import { candidates } from '../server/create-deployment';
import { deploymentsAct, deploymentsCandidates, jobsList } from '../shared/jobs';
import { jobText } from '../shared/copy';

let f: Awaited<ReturnType<typeof fixture>>, config: Awaited<ReturnType<typeof discover>>, jobs: Jobs;
const repo = 'Acme/newapp';
const request = () => ({ action: 'create', repo, slots: 1, allowMetered: false,
  modelKey: createHash('sha256').update(`openai-codex/gpt-6.3-astra/${f.root}/pi.json`).digest('hex').slice(0,16) } as const);
beforeEach(async () => {
  f = await fixture();
  vi.stubEnv('HOME', f.root);
  vi.stubEnv('PATH', `${f.root}:${process.env.PATH}`);
  await writeFile(f.configPath, f.toml + 'pi_provider="openai-codex"\npi_model="gpt-6.3-astra"\npi_providers="./pi.json"\n');
  await mkdir(`${f.root}/.claude/plugins`, { recursive: true });
  await mkdir(`${f.root}/skills/orbi/scripts`, { recursive: true });
  await writeFile(`${f.root}/.claude/plugins/installed_plugins.json`, JSON.stringify({ plugins: { 'kit@kit': [{ installPath: f.root }] } }));
  await writeFile(`${f.root}/gh`, `#!/bin/sh
case "$*" in
'api user/repos?affiliation=owner,organization_member&sort=pushed&per_page=100') echo '[{"full_name":"Example/project","permissions":{"push":true}},{"full_name":"Acme/newapp","pushed_at":"2026-12-01T00:00:00Z","permissions":{"push":true}},{"full_name":"Acme/no","permissions":{"push":false}}]';;
'api repos/Acme/newapp') echo '{"permissions":{"push":true}}';;
'repo clone Acme/newapp ${f.root}/newapp') echo "$*" >> "$HOME/log"; git init -q "$4" && git -C "$4" remote add origin https://github.com/Acme/newapp;;
*) exit 1;; esac`, { mode: 0o755 });
  await writeFile(`${f.root}/skills/orbi/scripts/orbi_control.py`, `import json,sys,os
with open('${f.root}/log','a') as log: print(' '.join(sys.argv[1:]),file=log)
if sys.argv[1]=='start': print(json.dumps(dict(action='start',status='started',preparation=dict(target='${f.root}/new.toml'))))
elif '4' in sys.argv: print('{"action":"set","error":{"code":"slot_error","mutated":false}}'); sys.exit(1)
else: print('{"action":"set","status":"applied"}')`);
  config = await discover(f.entry);
  jobs = new Jobs(config);
});
afterEach(async () => { jobs.shutdown(); vi.unstubAllEnvs(); await f.cleanup(); });
async function finish() {
  await vi.waitFor(() => expect(jobs.list()[0].state).not.toBe('running'), { timeout: 3000 });
  const result = jobsList.output.parse(jobs.list());
  expect(JSON.stringify(result)).not.toContain(f.root);
  return result[0];
}
it('lists push repos and opaque host choices, clones then starts and applies slots', async () => {
  const choices = deploymentsCandidates.output.parse(await candidates(config));
  expect(JSON.stringify(choices)).not.toContain(f.root);
  expect(choices.repositories).toEqual([{ nameWithOwner: 'Example/project', deployed: true, pushedAt: null },
    { nameWithOwner: repo, deployed: false, pushedAt: '2026-12-01T00:00:00Z' }]);
  expect(choices.models).toEqual([{ key: request().modelKey, provider: 'openai-codex', model: 'gpt-6.3-astra', count: 1 }]);
  expect(await jobs.act(deploymentsAct.input.parse({ ...request(), slots: 3 }))).toEqual({ jobId: 'job-1' });
  expect(await finish()).toMatchObject({ state: 'succeeded' });
  expect(await readFile(`${f.root}/log`, 'utf8')).toBe(`repo clone Acme/newapp ${f.root}/newapp
start --repo-dir ${f.root}/newapp --pi-providers ${f.root}/pi.json --pi-provider openai-codex --pi-model gpt-6.3-astra --json
set ${f.root}/new.toml slots 3 --json\n`);
});
it('refuses non-git and mismatched folders, reuses only the chosen origin', async () => {
  const dir = `${f.root}/newapp`;
  await mkdir(dir);
  expect(await jobs.act(request())).toEqual({ refused: 'checkout_conflict' });
  await mkdir(`${dir}/.git`);
  await writeFile(`${f.root}/git`, `#!/bin/sh\ntest "$*" = '-C ${dir} remote get-url origin' && cat "$HOME/origin"`, { mode: 0o755 });
  await writeFile(`${f.root}/origin`, 'https://github.com/Other/newapp');
  expect(await jobs.act(request())).toEqual({ refused: 'checkout_conflict' });
  await writeFile(`${f.root}/origin`, 'https://github.com/Acme/newapp \n');
  expect(await jobs.act(request())).toEqual({ refused: 'checkout_conflict' });
  expect(jobs.list()).toEqual([]);
  await writeFile(`${f.root}/origin`, 'git@github.com:acme/NewApp.git');
  await jobs.act({ ...request(), allowMetered: true, slots: 4 });
  expect(jobText(await finish())).toBe('Created with 1 slot; setting slots failed (slot_error).');
  expect(await readFile(`${f.root}/log`, 'utf8')).toMatch(/^start .* --allow-metered --json\nset /);
});
it('rejects unavailable selections without starting a job', async () => {
  expect(await jobs.act({ ...request(), repo: 'Example/project' })).toEqual({ refused: 'already_deployed' });
  expect(await jobs.act({ ...request(), repo: 'Acme/no' })).toEqual({ refused: 'push_required' });
  expect(await jobs.act({ ...request(), modelKey: '0'.repeat(16) })).toEqual({ refused: 'model_unavailable' });
  expect(jobs.list()).toEqual([]);
});

it('counts equal resolved selections, separates provider files and chooses the majority root', async () => {
  const entries = [];
  for (const id of ['other', 'luma']) {
    const configPath = `${f.root}/${id}.toml`;
    const repoDir = id === 'other' ? f.source + '/other' : `${f.root}/luma`;
    await mkdir(repoDir);
    await writeFile(configPath, f.toml.replace('"demo"', `"${id}"`).replace('Example/project', `Example/${id}`).replace(f.repoDir, repoDir)
      + `pi_provider="openai-codex"\npi_model="gpt-6.3-astra"\npi_providers="${id === 'other' ? 'other.json' : f.root + '/pi.json'}"\n`);
    entries.push({ ...f.entry, id, configPath });
  }
  config = await discover(...entries, f.entry);
  jobs = new Jobs(config);
  const { models } = await candidates(config);
  expect(models.map(m => m.count)).toEqual([2, 1]);
  expect(models[0].key).toBe(request().modelKey);
  expect(models[1].key).not.toBe(models[0].key);
  await jobs.act(request());
  expect(await finish()).toMatchObject({ state: 'succeeded', status: 'started' });
  expect(await readFile(`${f.root}/log`, 'utf8')).toBe(`repo clone Acme/newapp ${f.root}/newapp
start --repo-dir ${f.root}/newapp --pi-providers ${f.root}/pi.json --pi-provider openai-codex --pi-model gpt-6.3-astra --json\n`);
});

it('rediscovers the chosen repository when start omits preparation.target', async () => {
  const path = `${f.root}/discovered.toml`;
  await writeFile(path, f.toml.replace('"demo"', '"fresh"').replace('Example/project', 'acme/NewApp').replace(f.repoDir, `${f.root}/newapp`));
  vi.mocked(config.ports.hostInventory).mockResolvedValue('orbi-fresh@1.service loaded active running');
  vi.mocked(config.ports.unitEnvironment).mockResolvedValue(`Environment=ORBI_CONFIG=${path}`);
  await writeFile(`${f.root}/skills/orbi/scripts/orbi_control.py`, `import sys
if sys.argv[1]=='start': print('{"action":"start","status":"started"}')
else:
 assert sys.argv[1:]==['set','${path}','slots','3','--json']
 print('{"action":"set","status":"applied"}')`);
  await jobs.act({ ...request(), slots: 3 });
  expect(await finish()).toMatchObject({ state: 'succeeded', status: 'applied' });
  expect(config.catalog().entries[0].repo).toBe('acme/NewApp');
});

it('does not set slots after a failed start or claim success from a discovered service', async () => {
  await writeFile(`${f.root}/skills/orbi/scripts/orbi_control.py`, `import sys
assert sys.argv[1]=='start'
print('{"action":"start","error":{"code":"publication_conflict","mutated":true,"message":"${f.root}"}}')
sys.exit(2)`);
  await jobs.act({ ...request(), slots: 5 });
  expect(await finish()).toMatchObject({ state: 'failed', reason: 'publication_conflict', mutated: true });
});

it('locks the checkout during clone and stops on a nonzero clone exit', async () => {
  await writeFile(`${f.root}/gh`, `#!/bin/sh
if [ "$1" = api ]; then echo '{"permissions":{"push":true}}'; exit 0; fi
sleep .3; echo /secret; exit 7`);
  expect(await jobs.act(request())).toEqual({ jobId: 'job-1' });
  expect(await jobs.act(request())).toEqual({ refused: 'busy' });
  expect(await finish()).toMatchObject({ phase: 'clone', state: 'failed', reason: 'exit_7' });
  await expect(readFile(`${f.root}/log`)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('offers namespaced Pi model IDs without exposing the provider file', async () => {
  await writeFile(f.configPath, f.toml + 'pi_provider="openrouter"\npi_model="vendor/model:free"\npi_providers="./pi.json"\n');
  const choices = deploymentsCandidates.output.parse(await candidates(await discover(f.entry)));
  expect(choices.models).toEqual([{ provider: 'openrouter', model: 'vendor/model:free', count: 1,
    key: createHash('sha256').update(`openrouter/vendor/model:free/${f.root}/pi.json`).digest('hex').slice(0, 16) }]);
  expect(JSON.stringify(choices)).not.toContain(f.root);
});
