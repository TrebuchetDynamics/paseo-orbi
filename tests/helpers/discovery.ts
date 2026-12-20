import { vi } from 'vitest';
import { ConfigRepository } from '../../server/config';
import { ReadPorts } from '../../server/read-ports';
import { createGithubAccount } from '../../server/github-account';
import type { fixture } from './fixtures';

type Entry = Awaited<ReturnType<typeof fixture>>['entry'];
function standIn(port: ReadPorts, entries: Entry[]) {
  const families = new Map(entries.map(entry => [entry.id ? `orbi-${entry.id}` : 'orbi', entry]));
  vi.spyOn(port, 'hostInventory').mockImplementation(async source => [...families.keys()].map(name =>
    source === 'runtime' ? `${name}@1.service loaded active running` : `${name}@.service enabled`).join('\n'));
  vi.spyOn(port, 'unitEnvironment').mockImplementation(async unit => {
    const entry = families.get(unit.split('@')[0]);
    return entry ? `Environment=ORBI_CONFIG=${entry.configPath}` : '';
  });
  vi.spyOn(port, 'orbiVersion').mockImplementation(async home => entries.find(entry => entry.deployHome === home)!.adapter);
  const budget = { remaining: 1, limit: 2, reset: 1766140920 };
  vi.spyOn(port, 'githubAccount').mockImplementation(async endpoint => JSON.stringify(endpoint === 'user'
    ? { login: 'publisher-canary' } : { resources: { core: budget, graphql: budget } }));
}
export function discoveryHost(...entries: Entry[]) { standIn(ReadPorts.prototype, entries); }
export async function discover(...entries: Entry[]) {
  const repository = new ConfigRepository();
  standIn(repository.ports, entries);
  const lifetime = new AbortController();
  createGithubAccount(Promise.resolve(repository.ports), lifetime.signal);
  try { await repository.refresh(); } finally { lifetime.abort(); }
  return repository;
}
