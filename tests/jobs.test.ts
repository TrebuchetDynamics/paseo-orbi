import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixture } from './helpers/fixtures';
import { discover } from './helpers/discovery';
import { Jobs } from '../server/jobs';
import { deploymentsAct, jobsList } from '../shared/jobs';
import { jobText } from '../shared/copy';

const deploymentId = 'luma-62833c13';
const start = { deploymentId, action: 'start' } as const;
let repo: Awaited<ReturnType<typeof discover>>;
let f: Awaited<ReturnType<typeof fixture>>, jobs: Jobs, manifest: string, script: string;
beforeEach(async () => {
  f = await fixture();
  vi.stubEnv('HOME', f.root);
  await writeFile(f.configPath, f.toml.replace('unit_name = "demo"', `unit_name = "${deploymentId}"`));
  manifest = `${f.root}/.claude/plugins/installed_plugins.json`;
  script = `${f.root}/skills/orbi/scripts/orbi_control.py`;
  await mkdir(`${f.root}/.claude/plugins`, { recursive: true });
  await mkdir(`${f.root}/skills/orbi/scripts`, { recursive: true });
  await writeFile(manifest, JSON.stringify({ plugins: { 'kit@kit': [{ installPath: f.root }] } }));
  repo = await discover({ ...f.entry, id: deploymentId });
  jobs = new Jobs(repo);
});
afterEach(async () => { jobs?.shutdown(); vi.unstubAllEnvs(); await f.cleanup(); });
async function finished() {
  await vi.waitFor(() => expect(jobs.list(deploymentId)[0]?.state).not.toBe('running'));
  return jobsList.output.parse(jobs.list(deploymentId))[0];
}
it('runs only the discovered stop in the repo, rejects contention and resolves Kit anew', async () => {
  await writeFile(script, `import os,sys,time
assert os.getcwd() == '${f.repoDir}' and sys.flags.dont_write_bytecode
assert sys.argv[1:] == ['stop','--repo-dir','${f.repoDir}','--config','${f.configPath}','--json']
time.sleep(.15)
print('{"action":"stop","status":"stopped"}')`);
  await repo.refresh();
  expect(repo.catalog().entries[0].helperInstalled).toBe(true);
  const result = await jobs.act({ deploymentId, action: 'stop' });
  expect(result).toEqual({ jobId: jobs.list()[0].id });
  expect(jobs.list()[0].state).toBe('running');
  expect(await jobs.act(start)).toEqual({ refused: 'busy' });
  expect(jobText(await finished())).toBe('Stopped');
  expect(jobs.list('other')).toEqual([]);
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86400001);
  try { expect(jobs.list()).toEqual([]); } finally { now.mockRestore(); }
  await writeFile(manifest, '{"plugins":{}}');
  const reads = vi.mocked(repo.ports.hostInventory).mock.calls.length;
  await repo.services();
  expect(vi.mocked(repo.ports.hostInventory).mock.calls.length).toBeGreaterThan(reads);
  expect(repo.catalog().entries[0].helperInstalled).toBe(false);
  expect(await jobs.act(start)).toEqual({ refused: 'helper_missing' });
});
it.each([
  ['start', 2, '{"action":"start","error":{"code":"pin_mismatch","message":"/x/y","fix":"/secret","mutated":false}}', 'pin_mismatch', "Couldn't start: the engine checkout doesn't match its pinned version."],
  ['stop', 1, '{"action":"stop","error":{"code":"other","mutated":true}}', 'other', "Couldn't stop (other). Some changes may have been applied."],
  ['start', 0, '{"action":"start","status":"already-running"}', null, 'Already running'],
  ['update', 0, '{"action":"update","status":"unchanged"}', null, 'Already up to date'],
  ['start', 0, '{"action":"start","status":"stopped"}', 'unknown_status', null],
  ['start', 2, '{"action":"start","error":{"code":"/x/y","mutated":false}}', 'exit_2', null],
  ['start', 0, 'prose /secret', 'exit_0', null],
] as const)('projects only safe %s receipts (exit %i): %s', async (action, code, output, reason, text) => {
  await writeFile(script, `import sys\nprint('/secret',file=sys.stderr)\nprint('${output}')\nsys.exit(${code})`);
  await jobs.act({ deploymentId, action });
  const job = await finished();
  expect(job).toMatchObject({ reason, state: reason ? 'failed' : 'succeeded' });
  expect(JSON.stringify(job)).not.toMatch(/\/|secret|prose/);
  if (text) expect(jobText(job)).toBe(text);
});
it('validates slots and sends set with the absolute config', async () => {
  const input = { deploymentId, action: 'slots', slots: 3 };
  for (const slots of [undefined, 0, 2.5, 7]) expect(deploymentsAct.input.safeParse({ ...input, slots }).success).toBe(false);
  await writeFile(script, `import sys
assert sys.argv[1:] == ['set','${f.configPath}','slots','3','--json']
print('{"action":"set","status":"applied"}')`);
  await jobs.act(deploymentsAct.input.parse(input));
  expect(await finished()).toMatchObject({ state: 'succeeded', status: 'applied' });
});
it('kills the process group on deadline and warns about paused work', async () => {
  await writeFile(script, 'import time\ntime.sleep(60)');
  const kill = vi.spyOn(process, 'kill');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await jobs.act(start);
    vi.advanceTimersByTime(1200000);
    expect(kill).toHaveBeenCalledWith(expect.any(Number), 'SIGKILL');
    expect(kill.mock.calls[0][0]).toBeLessThan(0);
    expect(jobs.list()[0]).toMatchObject({ state: 'failed', reason: 'timeout' });
    expect(jobText(jobs.list()[0])).toContain("Start didn't finish in 20 minutes.");
  } finally { vi.useRealTimers(); kill.mockRestore(); }
});
it('limits the host to two concurrent children and records interruption only at shutdown', async () => {
  await writeFile(script, 'import time\ntime.sleep(60)');
  const deployment = repo.resolve(deploymentId);
  vi.spyOn(repo, 'resolve').mockImplementation(id => ({ ...deployment, id }));
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    const answers = await Promise.all(['one', 'two', 'three'].map(id => jobs.act({ ...start, deploymentId: id })));
    expect(answers.filter(a => 'refused' in a)).toEqual([{ refused: 'busy' }]);
    expect(jobs.list()).toHaveLength(2);
    jobs.shutdown();
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith('Orbi shutdown', expect.objectContaining({ state: 'failed', reason: 'interrupted' }));
    expect(jobs.list()).toEqual([]);
    expect(await jobs.act(start)).toEqual({ refused: 'disposed' });
  } finally { log.mockRestore(); }
});
