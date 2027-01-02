import { createHash } from 'node:crypto';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import contribute from '../index.server';
import { ReadError, ReadPorts } from '../server/read-ports';
import { discoveryHost } from './helpers/discovery';
import { afterEach, expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { fixture } from './helpers/fixtures';
import { ConfigRepository } from '../server/config';
import { DeploymentCatalog } from '../shared/common';
import { ServiceInventory } from '../shared/services';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
function host() {
  const repo = new ConfigRepository();
  const paths = new Map<string, string>();
  const units: string[] = [];
  const list = vi.spyOn(repo.ports, 'hostInventory').mockImplementation(async op => op === 'runtime' ? units.join('\n') : '');
  const show = vi.spyOn(repo.ports, 'unitEnvironment').mockImplementation(async unit => paths.get(unit) ?? '');
  const version = vi.spyOn(repo.ports, 'orbiVersion').mockResolvedValue('orbi 0.7.93\n');
  async function add(id: string, name = id, fallback = false) {
    const f = await fixture(); cleanups.push(f.cleanup);
    await writeFile(f.configPath, f.toml.replace('unit_name = "demo"', `unit_name = "${id}"`).replace('Example/project', `TrebuchetDynamics/${name}`).replace('= 2', '= 1'));
    const unit = `orbi-${id}@1.service`;
    units.push(`${unit} loaded active running`);
    paths.set(unit, `Environment=OTHER=x ${fallback ? '' : `"ORBI_CONFIG=${f.configPath}"`}\nWorkingDirectory=${fallback ? f.root : '/unrelated'}`);
    return f;
  }
  return { repo, units, paths, add, show, list, version };
}
it('discovers both path sources, folds insights and never publishes private paths', async () => {
  const { repo, units, add, show } = host();
  const f = await add('paseo-orbi-d83d9f85', 'paseo-orbi');
  await add('flutter-fractal-forg-d0a917a5', 'flutter-fractal-forg', true);
  await add('luma-62833c13', 'luma');
  units.push('orbi-luma-62833c13-insights@1.service loaded active running', 'orbi-casino@1.timer loaded failed failed');
  await repo.refresh();
  const catalog = DeploymentCatalog.parse(repo.catalog());
  expect(catalog.state).toBe('configured');
  expect(catalog.entries).toHaveLength(3);
  expect(catalog.entries[2]).toMatchObject({ id: 'paseo-orbi-d83d9f85', label: 'paseo-orbi', repo: 'TrebuchetDynamics/paseo-orbi', status: 'available', adapter: 'orbi-0.7.93', capacity: 1, helperInstalled: expect.any(Boolean) });
  expect(repo.resolve(catalog.entries[2].id)).toMatchObject({ workspaceShortcut: null, capacity: 1, keepFailedWorktrees: true });
  expect(Object.keys(repo.resolve(catalog.entries[2].id).labels).length).toBeGreaterThan(0);
  const inventory = ServiceInventory.parse(await repo.services());
  expect(inventory.groups).toHaveLength(4);
  expect(inventory.groups[0]).toMatchObject({ notSetUp: true, deploymentId: null });
  expect(inventory.groups[1].deploymentId).toBe('flutter-fractal-forg-d0a917a5');
  expect(inventory.groups[2].units).toHaveLength(2);
  expect(inventory.groups[2].units.find(unit => unit.id.includes('-insights@'))?.auxiliary).toBe(true);
  expect(show).toHaveBeenCalledTimes(4);
  expect(JSON.stringify({ inventory, catalog })).not.toMatch(/\/tmp\/|\/unrelated|ORBI_CONFIG/);
  expect(JSON.stringify(catalog)).not.toContain(f.root);
});
it('refreshes atomically, throttles automatic reads and isolates duplicates and multi-repo configs', async () => {
  const { repo, add, units, list, version } = host();
  await repo.refresh(); expect(repo.catalog().state).toBe('unconfigured');
  await add('one', 'same'); await add('two', 'Same'); await add('three');
  const f = await add('four'); await writeFile(f.configPath, f.toml.replace('unit_name = "demo"', 'unit_name = "four"').replace('"Example/project"','"A/a", "B/b"'));
  await repo.refresh(false); expect(list).toHaveBeenCalledTimes(2);
  version.mockRejectedValue(new Error('private'));
  const pending = repo.refresh(); expect(repo.catalog().entries).toEqual([]); await pending;
  expect(repo.catalog().entries.map(e => e.problems[0].code)).toEqual(['multiple_repositories','duplicate_deployment','adapter_unknown','duplicate_deployment']);
  expect(repo.resolve('three').adapter).toBe('orbi-unknown');
  expect(() => repo.resolve('one')).toThrow();
  units.length = 0; await repo.refresh(); expect(() => repo.resolve('three')).toThrow();
});
it('starts three version reads together and reuses successful labels until expiry or invalidation', async () => {
  const { repo, add, version, show } = host();
  await Promise.all(['one', 'two', 'three'].map(id => add(id)));
  let now = Date.now();
  vi.spyOn(repo.ports, 'clock').mockImplementation(() => new Date(now));
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  version.mockImplementation(async () => {
    if (version.mock.calls.length === 3) release();
    await ready;
    return 'orbi 0.7.93';
  });
  await repo.refresh();
  now += 61_000;
  await repo.refresh(false);
  await repo.refresh(true);
  expect(show).toHaveBeenCalledTimes(9);
  expect(version).toHaveBeenCalledTimes(3);
  now += 540_000;
  version.mockRejectedValue(new ReadError('process_limit'));
  await repo.refresh(false);
  expect(version).toHaveBeenCalledTimes(6);
  expect(repo.catalog().entries.map(entry => entry.problems)).toEqual([[], [], []]);
  expect(repo.resolve('one').adapter).toBe('orbi-0.7.93');
  version.mockResolvedValue('orbi 0.7.94');
  await repo.refresh();
  expect(repo.resolve('one').adapter).toBe('orbi-0.7.94');
  repo.invalidate();
  version.mockResolvedValue('orbi 0.7.95');
  await repo.refresh(false);
  expect(version).toHaveBeenCalledTimes(12);
  expect(repo.resolve('one').adapter).toBe('orbi-0.7.95');
}, 3000);

it('does not cache a version read that was in flight during an update', async () => {
  const { repo, add, version } = host();
  await add('one');
  version.mockImplementationOnce(async () => { repo.invalidate(); return 'orbi 0.7.92'; });
  await repo.refresh();
  await repo.refresh(false);
  expect(version).toHaveBeenCalledTimes(2);
  expect(repo.resolve('one').adapter).toBe('orbi-0.7.93');
});

it('supports twenty families with at most four version reads in flight', async () => {
  const { repo, add, version } = host();
  for (let i = 0; i < 20; i++) await add(`d${i}`);
  let active = 0, peak = 0;
  version.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return 'orbi 0.7.93';
  });
  await repo.refresh(); expect(repo.catalog().entries.filter(e => e.status === 'available')).toHaveLength(20);
  expect(peak).toBe(4);
});

it('uses the lowest loaded service or template slot, canonical ids and one version check per home', async () => {
  const { repo, units, paths, add, list, show, version } = host();
  const f = await add('Mixed_Name');
  const other = await add('Other');
  await writeFile(other.configPath, other.toml.replace('unit_name = "demo"', 'unit_name = "Other"').replace(other.deployHome, f.deployHome).replace('Example/project', 'Example/other'));
  units.length = 0;
  units.push('orbi-Mixed_Name@10.service loaded active running', 'orbi-Mixed_Name@2.service loaded inactive dead',
    'orbi-Mixed_Name@1.service masked failed failed');
  const quoted = `${f.root}/a b.toml`;
  await writeFile(quoted, f.toml.replace('unit_name = "demo"', 'unit_name = "Mixed_Name"'));
  paths.set('orbi-Mixed_Name@2.service', `Environment=OTHER=ignore "ORBI_CONFIG=${quoted.replace(' ', '\\x20')}"`);
  list.mockImplementation(async source => source === 'installed' ? 'orbi-Other@.service enabled' : units.join('\n'));
  await repo.refresh();
  expect(show.mock.calls).toEqual([['orbi-Mixed_Name@2.service', true], ['orbi-Other@1.service', true]]);
  expect(repo.catalog().entries.map(e => e.id)).toEqual([`d-${createHash('sha256').update(quoted).digest('hex').slice(0, 12)}`, 'other']);
  expect(repo.resolve('other').trustedPublisherLogins).toEqual([]);
  expect(version).toHaveBeenCalledTimes(1);
});

it('publishes newly installed families to registered RPCs after Services refresh and expires after 60 seconds', async () => {
  const f = await fixture(); cleanups.push(f.cleanup);
  discoveryHost(f.entry);
  let now = 1000;
  vi.spyOn(ReadPorts.prototype, 'clock').mockImplementation(() => new Date(now));
  const inventory = vi.spyOn(ReadPorts.prototype, 'hostInventory').mockResolvedValue('');
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const dispose = contribute({ handle: (contract: { name: string }, handler: (input: unknown) => Promise<unknown>) => {
    handlers.set(contract.name, handler);
  } } as unknown as PluginServerContext);
  try {
    const list = async () => DeploymentCatalog.parse(await handlers.get('deployments.list')!({}));
    expect((await list()).entries).toHaveLength(0);
    inventory.mockImplementation(async source => source === 'runtime' ? 'orbi-demo@1.service loaded active running' : '');
    await handlers.get('services.inventory')!({ manualRefresh: true });
    expect(inventory).toHaveBeenLastCalledWith('installed', expect.any(Number), true);
    expect((await list()).entries[0]).toMatchObject({ id: 'demo', status: 'available', label: 'project' });
    expect(await handlers.get('workspace.shortcut')!({ deploymentId: 'demo' })).toMatchObject({ state: 'not_configured' });
    inventory.mockResolvedValue(''); now += 59999;
    expect((await list()).entries).toHaveLength(1);
    now++;
    expect((await list()).entries).toHaveLength(0);
    expect(inventory).toHaveBeenLastCalledWith('installed', expect.any(Number), false);
    await expect(handlers.get('workspace.shortcut')!({ deploymentId: 'demo' })).rejects.toThrow('deployment_unavailable');
  } finally { await dispose(); vi.restoreAllMocks(); }
});

it('does not turn process contention into missing deployments on refresh', async () => {
  const { repo, add, show, list } = host();
  await add('one'); await repo.refresh();
  show.mockRejectedValueOnce(new ReadError('process_limit'));
  await repo.refresh();
  expect(repo.catalog().problems).toContainEqual({ source: 'systemd', code: 'process_limit' });
  expect((await repo.services()).groups[0]).toMatchObject({ notSetUp: false, deploymentId: 'one' });
  list.mockRejectedValueOnce(new ReadError('process_limit'));
  await repo.refresh();
  expect(repo.resolve('one').repo).toBe('TrebuchetDynamics/one');
  await repo.refresh(); expect(repo.catalog().problems).toEqual([]);
});
