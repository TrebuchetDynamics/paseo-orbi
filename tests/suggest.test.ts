import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { fixture } from './helpers/fixtures';
import { discover } from './helpers/discovery';
import { Jobs } from '../server/jobs';
import { absolutePath } from '../server/read-ports';
import { issuesSuggest, issuesSuggestions, jobsList } from '../shared/jobs';
import { jobText } from '../shared/copy';

const deploymentId = 'demo', repo = 'Acme/app';
const doc = { version: 1, repo, base_sha: 'abc', session_dir: '/h/x', suggestions: [
  { kind: 'new', issue: null, title: 'Add retry', why: 'Calls fail', code: 'src/a.ts:3', body: '…' },
  { kind: 'existing', issue: 12, title: 'Fix x', why: '…', code: '…', body: null },
] };
let f: Awaited<ReturnType<typeof fixture>>, jobs: Jobs, cli: string, env: string;
beforeEach(async () => {
  f = await fixture();
  await writeFile(f.configPath, f.toml.replace('Example/project', repo));
  jobs = new Jobs(await discover({ ...f.entry, repo }));
  await mkdir(`${f.deployHome}/.orbi/bin`, { recursive: true });
  cli = `${f.deployHome}/.orbi/bin/orbi`;
  env = `${f.deployHome}/.orbi/env`;
});
afterEach(async () => { jobs.shutdown(); vi.restoreAllMocks(); vi.unstubAllEnvs(); await f.cleanup(); });
async function finish() {
  await vi.waitFor(() => expect(jobs.list()[0].state).not.toBe('running'));
  return jobsList.output.parse(jobs.list())[0];
}
it('runs one deployment-local Suggest with systemd values, retaining only safe cards for a day', async () => {
  vi.stubEnv('HOST_ONLY', 'canary');
  const log = vi.spyOn(console, 'info');
  await writeFile(env, `# ignored\nPYTHONDONTWRITEBYTECODE=1\n;A=no\nPROVIDER_API_KEY = "secret key"\nA='one\ntwo'\nB=one\\\ntwo\\ space  \nC="a\\qb\\$c"\nD=end\\`);
  expect(absolutePath(env)).toBe(false);
  await writeFile(cli, `#!/usr/bin/python3
import os, sys
assert os.getcwd() == '${f.deployHome}'
assert sys.argv == ['${cli}','suggest','--config','${f.configPath}','--repo','Acme/app','--json','--count','3']
assert os.environ['ORBI_CONFIG'] == '${f.configPath}' and 'HOST_ONLY' not in os.environ
assert os.environ['PROVIDER_API_KEY'] == 'secret key'
assert os.environ['PYTHONDONTWRITEBYTECODE'] == '1' and os.environ['D'] == 'end'
assert os.environ['A'] == 'one\\ntwo' and os.environ['B'] == 'onetwo space' and os.environ['C'] == 'a\\\\qb$c'
print(os.environ['PROVIDER_API_KEY'], file=sys.stderr)
print('${JSON.stringify({ ...doc, suggestions: doc.suggestions.map(s => ({ ...s, size: 3, private: 'secret key' })) })}')`, { mode: 0o755 });
  expect(jobs.suggest(deploymentId, 3)).toEqual({ jobId: jobs.list()[0].id });
  expect(jobs.suggest(deploymentId, 3)).toEqual({ refused: 'busy' });
  expect(jobText(jobs.list()[0], undefined, Date.now() + 180000)).toBe('Reading the repository… 3 min');
  expect(await finish()).toMatchObject({ action: 'suggest', state: 'succeeded' });
  const result = issuesSuggestions.output.parse(jobs.suggestions(deploymentId));
  expect(result?.items).toEqual(doc.suggestions);
  await writeFile(cli, '#!/bin/sh\nexit 1');
  jobs.suggest(deploymentId, 1);
  expect(jobText(await finish())).toBe("Couldn't get suggestions (suggest_failed).");
  expect(jobs.suggestions(deploymentId)).toEqual(result);
  expect(JSON.stringify([jobs.list(), jobs.suggestions(deploymentId), log.mock.calls])).not.toMatch(/secret key|\/h\/x/);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86400001);
  expect(jobs.suggestions(deploymentId)).toBeNull();
});
it.each([
  [0, JSON.stringify({ ...doc, version: 2 }), 'unsupported_version'],
  [0, JSON.stringify({ ...doc, repo: 'Other/app' }), 'suggest_failed'],
  [0, JSON.stringify({ ...doc, suggestions: [{ ...doc.suggestions[0], body: 'echo secret key' }] }), 'suggest_failed'],
  [0, JSON.stringify({ ...doc, suggestions: [{ ...doc.suggestions[0], why: 'read /h/x' }] }), 'suggest_failed'],
  [0, JSON.stringify({ ...doc, suggestions: [{ ...doc.suggestions[0], body: 'echo private-auth' }] }), 'suggest_failed'],
  [0, JSON.stringify({ ...doc, suggestions: [{ ...doc.suggestions[0], code: '  ' }] }), 'suggest_failed'],
  [0, '{}{}', 'suggest_failed'], [1, JSON.stringify(doc), 'suggest_failed'],
] as const)('fails closed for exit %i and %s', async (code, stdout, reason) => {
  await writeFile(env, 'PROVIDER_API_KEY=secret key\nAUTH=private-auth');
  await writeFile(cli, `#!/bin/sh\necho 'suggest_failed repo=… reason=x' >&2\necho '${stdout}'\nexit ${code}`, { mode: 0o755 });
  jobs.suggest(deploymentId, 3);
  expect(await finish()).toMatchObject({ state: 'failed', reason });
  expect(jobs.suggestions(deploymentId)).toBeNull();
  expect(JSON.stringify(jobs.list())).not.toContain('reason=x');
});
it('rejects client overrides, bad counts and symlinked env', async () => {
  for (const count of [0, 4, 1.5]) expect(issuesSuggest.input.safeParse({ deploymentId, count }).success).toBe(false);
  expect(issuesSuggest.input.safeParse({ deploymentId, count: 3, repo }).success).toBe(false);
  await symlink(f.configPath, env);
  await writeFile(cli, `#!/bin/sh\necho '${JSON.stringify(doc)}'`, { mode: 0o755 });
  jobs.suggest(deploymentId, 3);
  expect((await finish()).reason).toBe('suggest_failed');
});
