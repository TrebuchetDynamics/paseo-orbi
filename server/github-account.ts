import { githubAccount, type GithubAccount } from '../shared/github-account';
import { GithubAccountError, type ReadPorts } from './read-ports';

function budget({ remaining, limit, reset }: { remaining: number; limit: number; reset: number }) {
  if (!Number.isSafeInteger(reset)) throw new Error('invalid_reset');
  return { remaining, limit, resetAt: new Date(reset * 1000).toISOString() };
}

async function observe(ports: ReadPorts, priority = false): Promise<GithubAccount> {
  const observedAt = ports.clock().toISOString();
  try {
    // Sequential reads leave a child slot free for Services inventory.
    const { login } = JSON.parse(await ports.githubAccount('user', priority));
    const { resources } = JSON.parse(await ports.githubAccount('rate_limit', priority));
    return githubAccount.output.parse({ state: 'connected', login, observedAt,
      rest: budget(resources.core), graphql: budget(resources.graphql) });
  } catch (error) {
    const empty = { observedAt, login: null, rest: null, graphql: null };
    if (error instanceof GithubAccountError && error.code === 'auth_denied') return { ...empty, state: 'logged_out' };
    return { ...empty, state: 'unavailable', reason: error instanceof GithubAccountError ? 'not_installed' : 'read_failed' };
  }
}

// The plugin process owns one host gh context. Reuse its RPC reader and cache.
let current: ReturnType<typeof createGithubAccount> | undefined;
export async function githubLogin(): Promise<string | null> {
  return current ? (await current({})).login : null;
}

export function createGithubAccount(ports: Promise<ReadPorts>, signal: AbortSignal) {
  let cached: Promise<GithubAccount> | undefined;
  let expires = 0;
  const read = async ({ manualRefresh }: { manualRefresh?: boolean }): Promise<GithubAccount> => {
    const host = await ports;
    const now = host.clock().getTime();
    if (manualRefresh || !cached || now >= expires) {
      expires = now + 60_000;
      cached = observe(host, manualRefresh);
    }
    return cached;
  };
  current = read;
  signal.addEventListener('abort', () => { if (current === read) current = undefined; }, { once: true });
  return read;
}
