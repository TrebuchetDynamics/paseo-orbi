import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ConfigRepository } from '../server/config';
import { GitHubReader } from '../server/github';
import { ReadPorts } from '../server/read-ports';
import { issuesCreate } from '../shared/issues';

const input = { deploymentId: 'demo', title: ' Fix login ', body: 'Steps…', queue: true };
function setup(dispatch?: string) {
  const repo = 'Acme/app';
  const repository = { resolve: () => ({ repo, labels: { queue: 'ai-ready' } }) } as unknown as ConfigRepository;
  const ports = new ReadPorts(repository);
  const keys = dispatch ? { dispatch_label: { value: dispatch, source: 'repository' } } : {};
  const config = vi.spyOn(ports.orbi, 'run').mockResolvedValue({ ok: true, data: { version: 1, repositories: [{ repo, keys, policy: { state: 'absent' } }] } });
  return { ports, config, reader: new GitHubReader(repository, ports) };
}

it.each([undefined, 'bot-queue', null])('posts only the requested fields (dispatch %s) and refreshes cached lists', async dispatch => {
  const { reader, ports, config } = setup(dispatch ?? undefined);
  const run = vi.spyOn(ports['operations'], 'run').mockResolvedValue('{"number":77}');
  const read = vi.spyOn(ports, 'process').mockResolvedValue('HTTP/2 200 OK\r\n\r\n[]');
  await reader.listIssues('demo', 1);
  expect(await reader.create({ ...input, queue: dispatch !== null })).toEqual({ ok: true, issue: 77 });
  expect(run.mock.calls.map(call => call.slice(0, 2))).toEqual([['gh', ['api', '--method', 'POST', 'repos/Acme/app/issues',
    '-f', 'title=Fix login', '-f', 'body=Steps…', ...(dispatch === null ? [] : ['-f', `labels[]=${dispatch ?? 'ai-ready'}`])]]]);
  expect(config).toHaveBeenCalledTimes(dispatch === null ? 0 : 1);
  await reader.listIssues('demo', 1);
  expect(read).toHaveBeenCalledTimes(2);
});

it('rejects invalid drafts before config or gh', async () => {
  const { reader, ports, config } = setup();
  const run = vi.spyOn(ports['operations'], 'run').mockResolvedValue('{}');
  for (const invalid of [{ title: '   ' }, { title: 'x'.repeat(257) }, { body: 'x'.repeat(60001) }, { repo: 'other/repo' }]) {
    expect(issuesCreate.input.safeParse({ ...input, ...invalid }).success).toBe(false);
    expect(await reader.create({ ...input, ...invalid })).toEqual({ ok: false, reason: 'failed' });
  }
  expect(config).not.toHaveBeenCalled(); expect(run).not.toHaveBeenCalled();
});

it('distinguishes denied and logged out from a rate limit and pauses writes for one minute', async () => {
  const { reader, ports } = setup();
  const dir = await mkdtemp(join(tmpdir(), 'issue-create-'));
  const clock = vi.spyOn(ports, 'clock').mockReturnValue(new Date(0));
  try {
    vi.stubEnv('PATH', dir);
    const gh = (script: string) => writeFile(join(dir, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
    for (const [message, reason] of [['Forbidden (HTTP 403)', 'forbidden'], ['Bad credentials (HTTP 401)', 'logged_out'], ['API rate limit exceeded (HTTP 403)', 'rate_limited']]) {
      await gh(`echo 'gh: ${message}' >&2; exit 1`);
      expect(await reader.create(input)).toEqual({ ok: false, reason });
    }
    await gh(`echo '{"number":77}'`);
    clock.mockReturnValue(new Date(59999));
    expect(await reader.create(input)).toEqual({ ok: false, reason: 'rate_limited' });
    clock.mockReturnValue(new Date(60000));
    expect(await reader.create(input)).toEqual({ ok: true, issue: 77 });
  } finally { vi.unstubAllEnvs(); await rm(dir, { recursive: true }); }
});
