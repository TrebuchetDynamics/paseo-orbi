import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readDeploymentConfig } from '../server/fleet';
import { ConfigRepository } from '../server/config';
import { ReadPorts } from '../server/read-ports';
import { fixture } from './helpers/fixtures';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function setup(body: string, override = false) {
  const f = await fixture(); cleanups.push(f.cleanup);
  const binary = override ? join(f.root, 'custom') : join(f.deployHome, '.orbi/bin/orbi');
  await mkdir(dirname(binary), { recursive: true });
  await writeFile(binary, `#!${process.execPath}
require('node:fs').appendFileSync('calls', JSON.stringify({pid:process.pid,args:process.argv.slice(2)})+'\\n');
${body}`, { mode: 0o700 });
  if (override) await f.save([{ ...f.entry, orbiCli: binary }]);
  const repo = await ConfigRepository.load(f.authorization);
  const ports = new ReadPorts(repo); cleanups.push(() => ports.dispose());
  const calls = async () => (await readFile(join(f.deployHome, 'calls'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { ...f, binary, repo, cli: ports.orbi, calls };
}
const config = { kind: 'config' } as const;
const failure = (code: string) => ({ ok: false, problem: { source: 'orbi', code } });

it('runs only authorized forms with deployment cwd, isolated environment and per-reader versions', async () => {
  const f = await setup('console.log(JSON.stringify({version:1, env:process.env, cwd:process.cwd()}))');
  const result = await Promise.all([f.cli.run('demo', config, [1]), f.cli.run('demo', config, [2])]);
  expect(result).toEqual([{ ok: true, data: { version: 1, cwd: f.deployHome,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ORBI_CONFIG: f.configPath } } }, failure('unsupported_version')]);
  await f.cli.run('demo', { kind: 'status' }, [1]);
  await f.cli.run('demo', { kind: 'status', issue: 17 }, [1]);
  await f.cli.run('demo', { kind: 'explain', issue: 42 }, [1]);
  await expect(f.cli.run('other', config, [1])).rejects.toThrow('deployment_unavailable');
  for (const command of [{ kind: 'suggest' }, {}, { kind: 'explain' }, { kind: 'config', issue: 1 },
    ...[0, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1].map(issue => ({ kind: 'status', issue }))]) {
    expect(await f.cli.run('demo', command as never, [1])).toEqual(failure('invalid_response'));
  }
  expect((await f.calls()).map(c => c.args)).toEqual([['config', '--json'], ['status', '--json'],
    ['status', '--json', '--issue', '17'], ['explain', '42', '--json']]);
});

it('uses a canonical override, without exposing it or accepting aliases', async () => {
  const f = await setup(`console.log('{"version":2}')`, true);
  expect(await f.cli.run('demo', config, [1])).toEqual(failure('unsupported_version'));
  expect(JSON.stringify(f.repo.catalog())).not.toContain(f.binary);
  const alias = join(f.root, 'alias'); await symlink(f.binary, alias);
  for (const orbiCli of ['custom', alias, f.root, `${f.root}/./custom`]) {
    const repo = await ConfigRepository.load(await f.save([{ ...f.entry, orbiCli }]));
    expect(() => repo.resolve('demo')).toThrow('deployment_unavailable');
  }
});

it.each(['null', '[]', '{}', '{"version":"1"}', '{"version":1.5}', '{"version":1}{}', 'bad'])('rejects %s', async text => {
  const f = await setup(`console.log('${text}')`);
  expect(await f.cli.run('demo', config, [1])).toEqual(failure('invalid_response'));
});
it('does not publish stdout on error or pause on unrelated warnings', async () => {
  const f = await setup(`console.log('{"version":1}'); console.error('rate limit'); process.exitCode=1`);
  expect(await f.cli.run('demo', config, [1])).toEqual(failure('process_failed'));
});
it('pauses across commands until manual refresh or 60 seconds', async () => {
  const f = await setup(`if(process.argv[2]==='status') {
    console.error('ERROR detail\\nstatus_failed scope=x reason=GraphQL: API rate limit already exceeded'); process.exitCode=1;
  } else console.log('{"version":1}')`);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const status = { kind: 'status' } as const;
  expect(await f.cli.run('demo', status, [1])).toEqual(failure('rate_limited'));
  clock.mockReturnValue(60999);
  expect(await f.cli.run('demo', config, [1])).toEqual(failure('rate_limited'));
  expect(await f.calls()).toHaveLength(1);
  expect(await f.cli.run('demo', config, [1], { manualRefresh: true })).toMatchObject({ ok: true });
  expect(await f.cli.run('demo', status, [1])).toEqual(failure('rate_limited'));
  clock.mockReturnValue(120999);
  expect(await f.cli.run('demo', config, [1])).toMatchObject({ ok: true });
  expect(await f.calls()).toHaveLength(4);
});
it.each([['process_timeout', ''], ['read_limit', `process.stdout.write('x'.repeat(1024*1024+1))`]])('kills and reaps on %s', async (code, output) => {
  const f = await setup(`${output}; setTimeout(()=>{}, 30000)`);
  const start = Date.now();
  expect(await f.cli.run('demo', config, [1])).toEqual(failure(code));
  if (code === 'process_timeout') expect(Date.now() - start).toBeGreaterThanOrEqual(19900);
  const [call] = await f.calls();
  expect(() => process.kill(call.pid, 0)).toThrow(/ESRCH/);
}, 25000);

it.each([['invalid', 3], ['read_failed', 1]] as const)('reads only the authorized repository and masks config paths on %s', async (state, code) => {
  const policy = { state, reason: 'policy problem', sha: null };
  const keys = { repo_dir: { value: 'private', source: 'host' }, config: { value: null, source: 'default' },
    pi_extensions: { value: [{ source: '/private/extension', enabled: true, env: { TOKEN: 'private' } }], source: 'host' },
    prompt: { value: '/private/prompt', source: 'default' }, context_files: { host: ['/private/file'], repository: ['README.md'] },
    max_concurrency: { value: 1, source: 'host' } };
  const document = { version: 1, config: '/private', repositories: [
    { repo: 'Other/repo', policy: { state: 'absent' }, keys: {} }, { repo: 'Example/project', policy, keys }] };
  const f = await setup(`console.log(JSON.stringify(${JSON.stringify(document)})); process.exitCode=${code}`);
  const result = await readDeploymentConfig(f.repo, f.cli, 'demo');
  expect(result).toEqual({ policy, keys: { repo_dir: { value: 'set', source: 'host' }, config: { value: 'unset', source: 'default' },
    pi_extensions: { value: [{ source: 'set', enabled: true }], source: 'host' },
    prompt: { value: 'set', source: 'default' }, context_files: { host: ['set'], repository: ['README.md'] }, max_concurrency: keys.max_concurrency } });
  await expect(readDeploymentConfig(f.repo, f.cli, 'unknown')).rejects.toThrow('deployment_unavailable');
  expect((await f.calls()).map(c => c.args)).toEqual([['config', '--json']]);
});

it('rejects unsupported config documents and missing authorized rows', async () => {
  const f = await setup(`console.log(JSON.stringify({version:2, repositories:[]}))`);
  await expect(readDeploymentConfig(f.repo, f.cli, 'demo')).rejects.toThrow('unsupported_version');
  await writeFile(f.binary, `#!${process.execPath}\nconsole.log(JSON.stringify({version:1, repositories:[{repo:'Other/repo',policy:{state:'absent'},keys:{}}]}))`);
  await expect(readDeploymentConfig(f.repo, f.cli, 'demo')).rejects.toThrow('invalid_response');
});
