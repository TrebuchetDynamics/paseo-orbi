import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { fixture } from './helpers/fixtures';
import { discover } from './helpers/discovery';
import { Jobs } from '../server/jobs';
import { candidates } from '../server/create-deployment';
import { jobsList, jobMinutes } from '../shared/jobs';
import { jobText, updateRowText } from '../shared/copy';

let f: Awaited<ReturnType<typeof fixture>>, config: Awaited<ReturnType<typeof discover>>, jobs: Jobs;
let helper: string;
const deploymentId = 'demo';
beforeEach(async () => {
  f = await fixture();
  vi.stubEnv('HOME', f.root);
  vi.stubEnv('PATH', `${f.root}:${process.env.PATH}`);
  await writeFile(f.configPath, f.toml + 'pi_provider="openai-codex"\npi_model="gpt-6.3-astra"\npi_providers="./pi.json"\n');
  const other = `${f.root}/other.toml`;
  await writeFile(other, f.toml.replace('"demo"', '"other"').replace('Example/project', 'Example/other') +
    'pi_provider="zai"\npi_model="glm-5"\npi_providers="./pi.json"\npi_thinking="high"\n');
  await mkdir(`${f.root}/.claude/plugins`, { recursive: true });
  await mkdir(`${f.root}/skills/orbi/scripts`, { recursive: true });
  await writeFile(`${f.root}/.claude/plugins/installed_plugins.json`, JSON.stringify({ plugins: { 'kit@kit': [{ installPath: f.root }] } }));
  helper = `${f.root}/skills/orbi/scripts/orbi_control.py`;
  await writeFile(helper, `import sys,time
assert sys.flags.dont_write_bytecode
with open('${f.root}/log','a') as log: print(' '.join(sys.argv[1:]),file=log)
if sys.argv[1]=='start': time.sleep(.2)
print('{"action":"set","status":"applied"}')`);
  config = await discover(f.entry, { ...f.entry, id: 'other', repo: 'Example/other', configPath: other });
  jobs = new Jobs(config);
});
afterEach(async () => { jobs.shutdown(); vi.unstubAllEnvs(); await f.cleanup(); });
async function finish() {
  await vi.waitFor(() => expect(jobs.list()[0].state).not.toBe('running'), { timeout: 3000 });
  const result = jobsList.output.parse(jobs.list())[0];
  expect(JSON.stringify(result)).not.toContain(f.root);
  return result;
}
it('uses the source thinking level, target config and only explicit metered permission', async () => {
  const { models } = await candidates(config, true);
  const input = { deploymentId, action: 'model', modelKey: models.find(m => m.provider === 'zai')!.key, allowMetered: false } as const;
  expect(await jobs.act({ ...input, modelKey: '0'.repeat(16) })).toEqual({ refused: 'model_unavailable' });
  await jobs.act(input);
  expect(jobText(await finish())).toBe('Model changed to zai/glm-5');
  await jobs.act({ ...input, allowMetered: true, modelKey: models.find(m => m.provider === 'openai-codex')!.key });
  await finish();
  expect(await readFile(`${f.root}/log`, 'utf8')).toBe(`set ${f.configPath} model zai/glm-5 high --json\nset ${f.configPath} model openai-codex/gpt-6.3-astra --allow-metered --json\n`);
  await writeFile(helper, `print('{"action":"set","error":{"code":"provider_unavailable","mutated":true}}'); exit(2)`);
  await jobs.act(input);
  expect(jobText(await finish())).toBe("This deployment's model catalog doesn't include zai/glm-5. Some changes may have been applied.");
});
it('lists open titles and sets the milestone via the deployed CLI', async () => {
  await writeFile(`${f.root}/gh`, `#!/bin/sh\ntest "$*" = 'api repos/Example/project/milestones?state=open&per_page=100' && echo '[{"title":"v1.0"},{"title":"v1.1"}]'`, { mode: 0o755 });
  expect(await config.ports.milestones(deploymentId)).toEqual(['v1.0', 'v1.1']);
  await unlink(helper);
  const bin = `${f.deployHome}/.orbi/bin`;
  await mkdir(bin, { recursive: true });
  await writeFile(`${bin}/orbi`, `#!/bin/sh\ntest "$*" = 'milestone set --config ${f.configPath} v1.1' || exit 3`, { mode: 0o755 });
  const input = { deploymentId, action: 'milestone', title: 'v1.1' } as const;
  await jobs.act(input);
  expect(jobText(await finish())).toBe('Milestone set to v1.1');
  await jobs.act({ ...input, title: 'v1.0' });
  expect(jobText(await finish())).toBe("Couldn't set the milestone (exit_3).");
});
it('locks the host in both directions and keeps only public update rows on exit 1', async () => {
  expect(jobMinutes).toMatchObject({ model: 35, milestone: 2, update_all: 60 });
  const all = { action: 'update_all' } as const;
  await jobs.act({ deploymentId, action: 'start' });
  expect(await jobs.act(all)).toEqual({ refused: 'busy' });
  await finish();
  await writeFile(helper, `import sys,time
assert sys.argv[1:]==['update','all','--wait-minutes','50','--json']
time.sleep(.1)
print('{"status":"incomplete","deployments":[{"config":"${f.configPath}","repo":"Example/project","status":"updated","old_version":"0.7.92","new_version":"0.7.93"},{"config":"${f.root}/other.toml","repo":"Example/other","status":"failed","error":{"code":"pin_mismatch","mutated":false,"message":"${f.root}"}}]}'); sys.exit(1)`);
  await jobs.act(all);
  expect(await jobs.act({ deploymentId, action: 'start' })).toEqual({ refused: 'busy' });
  const job = await finish();
  expect(jobText(job)).toBe("Some deployments didn't update");
  expect(job.deployments?.map(row => row.deploymentId)).toEqual(['demo', 'other']);
  expect(job.deployments?.map(updateRowText)).toEqual(['Example/project · Updated · 0.7.92 → 0.7.93', "Example/other · Couldn't update (pin_mismatch) · ? → ?"]);
});
it('reports complete updates even for a config outside the discovered catalog', async () => {
  await writeFile(helper, `print('{"status":"complete","deployments":[{"config":"${f.root}/unknown.toml","repo":"Example/unknown","deploy_home":"${f.root}","status":"up_to_date"}]}')`);
  await jobs.act({ action: 'update_all' });
  const result = await finish();
  expect(result).toMatchObject({ state: 'succeeded', status: 'complete', deploymentId: null,
    deployments: [{ deploymentId: null, repo: 'Example/unknown', status: 'up_to_date' }] });
  expect(jobText(result)).toBe('All deployments updated');
});
