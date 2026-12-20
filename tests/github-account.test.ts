import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import contribute from '../index.server';
import { githubLogin } from '../server/github-account';
import { githubAccount, type GithubAccount } from '../shared/github-account';

let dir: string, dispose: () => Promise<void>;
let read: (input: { manualRefresh?: boolean }) => Promise<GithubAccount>;
const gh = (script: string) => writeFile(join(dir, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'account-'));
  vi.stubEnv('PATH', dir);
  vi.stubEnv('PASEO_ORBI_CONFIG', undefined);
  dispose = contribute({ handle(contract, handler) {
    if (contract.name === 'github.account') read = handler as unknown as typeof read;
  } } as Parameters<typeof contribute>[0]);
});
afterEach(async () => {
  await dispose(); vi.unstubAllEnvs(); vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});
const secret = 'ghp_private /home/operator raw-stderr';
it('projects fixed host reads, shares login for 60 seconds and bypasses on manual refresh', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  await gh(`case "$*" in
  'api user') echo '{"login":"octo","token":"${secret}"}' ;;
  'api rate_limit') echo '{"resources":{"core":{"remaining":4812,"limit":5000,"reset":1766140920},"graphql":{"remaining":0,"limit":5000,"reset":1766140920}}}' ;;
  *) exit 1;; esac`);
  const result = await read({});
  const resetAt = new Date(1766140920000).toISOString();
  expect(githubAccount.output.parse(result)).toMatchObject({ state: 'connected', login: 'octo',
    rest: { remaining: 4812, limit: 5000, resetAt }, graphql: { remaining: 0, limit: 5000, resetAt } });
  expect(JSON.stringify(result)).not.toMatch(/ghp_|\/home|raw-stderr/);
  await gh('exit 4');
  vi.setSystemTime(Date.now() + 59999);
  expect(await githubLogin()).toBe('octo');
  vi.setSystemTime(Date.now() + 1);
  expect((await read({})).state).toBe('logged_out');
  await rm(join(dir, 'gh'));
  expect(await read({ manualRefresh: true })).toMatchObject({ state: 'unavailable', reason: 'not_installed' });
});
it.each(['exit 4', 'echo "gh auth login" >&2; exit 1', 'echo "gh: Bad credentials (HTTP 401)" >&2; exit 1'])('sanitizes auth failures: %s', async script => {
  await gh(`echo '${secret}' >&2; ${script}`);
  const result = await read({});
  expect(githubAccount.output.parse(result)).toMatchObject({ state: 'logged_out', login: null });
  expect(JSON.stringify(result)).not.toMatch(/ghp_|\/home|raw-stderr|gh auth login/);
  expect(await githubLogin()).toBeNull();
});

it('does not publish a malformed login or label a read failure as missing gh', async () => {
  await gh(`echo '{"login":"${secret}","resources":{"core":{"remaining":1,"limit":1,"reset":1},"graphql":{"remaining":1,"limit":1,"reset":1}}}'`);
  const result = await read({});
  expect(githubAccount.output.parse(result)).toMatchObject({ state: 'unavailable', reason: 'read_failed', login: null });
  expect(JSON.stringify(result)).not.toMatch(/ghp_|\/home|raw-stderr/);
});
