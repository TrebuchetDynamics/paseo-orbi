import { writeFile } from 'node:fs/promises';
import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server';
import { afterEach, expect, it, vi } from 'vitest';
import contribute from '../index.server';
import { sessionsList, sessionsStart } from '../shared/sessions';
import { discoveryHost } from './helpers/discovery';
import { fixture } from './helpers/fixtures';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); vi.restoreAllMocks(); });
type Agent = { id: string; cwd: string; provider?: string; model?: string | null; thinkingOptionId?: string | null; archivedAt?: string; labels?: Record<string, string> };

async function setup(agents: (repoDir: string) => Agent[], pi = false) {
  const f = await fixture(); cleanups.push(f.cleanup);
  if (pi) await writeFile(f.configPath, `${f.toml}pi_provider = "openai-codex"\npi_model = "gpt-6"\npi_providers = "${f.root}/providers.json"\n`);
  discoveryHost(f.entry);
  const entries = agents(f.repoDir).map((agent, i) => ({ project: null, agent: { provider: 'claude', model: 'opus', title: `Session ${agent.id}`, status: 'idle',
    updatedAt: new Date(2026, 11, 23, 12, 0, -i).toISOString(), labels: {}, ...agent } }));
  const list = vi.fn(async () => ({ entries }));
  const create = vi.fn(async (_: unknown) => ({ id: 'agent-new' }));
  const open = vi.fn(async (_: string) => ({ agents: { create } }));
  const listAvailable = vi.fn(async () => ({ providers: [{ provider: 'pi', available: true }] }));
  const context = { paseo: { agents: { list }, workspaces: { open }, providers: { listAvailable } } } as unknown as PluginHandlerContext;
  const handlers = new Map<unknown, (input: unknown, context: PluginHandlerContext) => Promise<unknown>>();
  cleanups.push(contribute({ handle: handlers.set.bind(handlers) } as unknown as PluginServerContext));
  const read = async () => sessionsList.output.parse(await handlers.get(sessionsList)!(sessionsList.input.parse({ deploymentId: 'demo' }), context));
  const start = async (input: object) => sessionsStart.output.parse(await handlers.get(sessionsStart)!(sessionsStart.input.parse({ deploymentId: 'demo', ...input }), context));
  return { ...f, read, start, list, create, open, listAvailable };
}

it('lists only unarchived sessions in the checkout or labelled for the deployment, without paths', async () => {
  const f = await setup(repoDir => [
    { id: 'here', cwd: repoDir, labels: { 'orbi.issue': '66' } as Record<string, string> }, { id: 'elsewhere', cwd: '/srv/other' },
    { id: 'archived', cwd: repoDir, archivedAt: '2026-12-23T00:00:00.000Z' },
    { id: 'labelled', cwd: '/srv/other', model: null, labels: { 'orbi.deployment': 'demo', 'orbi.issue': 'x' } },
  ]);
  const result = await f.read();
  expect(result.sessions.map(s => [s.agentId, s.issue])).toEqual([['here', 66], ['labelled', null]]);
  expect(result.sessions[0]).toMatchObject({ title: 'Session here', provider: 'claude', model: 'opus', status: 'idle' });
  expect(JSON.stringify(result)).not.toMatch(/cwd|\/srv\/other/);
  expect(JSON.stringify(result)).not.toContain(f.root);
  expect(f.list).toHaveBeenCalledWith({ sort: [{ key: 'updated_at', direction: 'desc' }], page: { limit: 200 } });
  f.list.mockRejectedValueOnce(new Error('/srv/other failed'));
  await expect(f.read()).rejects.toThrow(/^sessions_unavailable$/);
});

it('returns the 20 newest sessions', async () => {
  const f = await setup(cwd => Array.from({ length: 21 }, (_, i) => ({ id: `s${i}`, cwd })));
  expect((await f.read()).sessions.map(s => s.agentId)).toEqual(Array.from({ length: 20 }, (_, i) => `s${i}`));
});

it('offers distinct models from this checkout first, then the host, then the deployment', async () => {
  const f = await setup(repoDir => [
    { id: 'a', cwd: '/srv/other', provider: 'codex', model: 'gpt' }, { id: 'b', cwd: repoDir, model: null },
    { id: 'c', cwd: repoDir, thinkingOptionId: 'high' }, { id: 'd', cwd: repoDir }, { id: 'e', cwd: '/srv/other' },
    ...[1, 2, 3].map(n => ({ id: `x${n}`, cwd: '/srv/other', model: `m${n}` })),
  ], true);
  const { choices } = await f.read();
  expect(choices.map(c => c.label)).toEqual(['claude/opus · high', 'claude/opus', 'codex/gpt', 'claude/m1', 'claude/m2', 'pi/openai-codex/gpt-6']);
  expect(new Set(choices.map(c => c.key)).size).toBe(6);
  expect(await f.start({ purpose: 'open', choiceKey: choices[5].key })).toEqual({ agentId: 'agent-new' });
  expect(f.create).toHaveBeenLastCalledWith({ config: { provider: 'pi/openai-codex/gpt-6' }, title: 'project', labels: { 'orbi.deployment': 'demo' } });
  await f.start({ purpose: 'plan', choiceKey: choices[0].key });
  expect(f.create).toHaveBeenLastCalledWith({ config: { provider: 'claude/opus', thinkingOptionId: 'high' }, title: 'Plan issues',
    prompt: expect.stringContaining('Help me plan new GitHub issues for Orbi in Example/project.'), labels: { 'orbi.deployment': 'demo' } });
  f.listAvailable.mockResolvedValue({ providers: [{ provider: 'pi', available: false }] });
  expect((await f.read()).choices).toHaveLength(5);
  f.listAvailable.mockRejectedValue(new Error('offline'));
  expect((await f.read()).choices).toHaveLength(5);
});

it('starts one briefed session for identical simultaneous requests', async () => {
  const f = await setup(cwd => [{ id: 'a', cwd }]);
  const input = { purpose: 'unblock', issue: 66, choiceKey: (await f.read()).choices[0].key };
  expect(await Promise.all([f.start(input), f.start(input)])).toEqual([{ agentId: 'agent-new' }, { agentId: 'agent-new' }]);
  expect(f.open.mock.calls).toEqual([[f.repoDir]]);
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(f.create).toHaveBeenCalledWith({ config: { provider: 'claude/opus' }, title: 'Unblock #66',
    prompt: expect.stringContaining('https://github.com/Example/project/issues/66'), labels: { 'orbi.deployment': 'demo', 'orbi.issue': '66' } });
  await f.start(input); expect(f.create).toHaveBeenCalledTimes(2);
});

it('refuses an unknown model or a missing issue without side effects, and reports a failed start', async () => {
  const f = await setup(cwd => [{ id: 'a', cwd }]);
  const choiceKey = (await f.read()).choices[0].key;
  expect(await f.start({ purpose: 'plan', choiceKey: 'unknown' })).toEqual({ refused: 'choice_unavailable' });
  expect(await f.start({ purpose: 'unblock', choiceKey })).toEqual({ refused: 'issue_required' });
  expect(f.open).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled();
  f.create.mockRejectedValueOnce(new Error('/srv/private'));
  expect(await f.start({ purpose: 'plan', choiceKey })).toEqual({ refused: 'failed' });
});
