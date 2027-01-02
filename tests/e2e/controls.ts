import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, vi } from 'vitest';
import contribute from '../../index.server';
import { servicesBoard, servicesWork } from '../../shared/board';
import { deploymentsList } from '../../shared/common';
import { githubAccount } from '../../shared/github-account';
import { issuesAnswer, issuesCreate, issuesRelabel } from '../../shared/issues';
import { deploymentsAct, deploymentsCandidates, deploymentsMilestones, issuesCommand, issuesSuggest, issuesSuggestions, jobsList, type Job } from '../../shared/jobs';
import { sessionsList, sessionsStart } from '../../shared/sessions';
import { refusedCopy } from '../../shared/copy';
import { fixture } from '../helpers/fixtures';
import { boundedWait, controlHost } from './harness';

export async function exerciseControls() {
  const data = await fixture();
  const home = data.root;
  let dispose: (() => Promise<void>) | undefined;
  try {
    const host = await controlHost(home);
    vi.stubEnv('HOME', home);
    vi.stubEnv('PATH', host.bin);
    type Handler = (input: unknown, context: PluginHandlerContext) => Promise<unknown>;
    const handlers = new Map<string, Handler>();
    dispose = contribute({
      handle({ name }: { name: string }, handler: Handler) { handlers.set(name, handler); },
    } as unknown as PluginServerContext);
    const create = vi.fn(async () => ({ id: 'agent-new' }));
    const context = { paseo: {
      agents: { list: async () => ({ entries: [{ agent: { id: 'agent-1', cwd: home, title: null, provider: 'claude', model: 'opus',
        status: 'idle', updatedAt: '2026-12-23T00:00:00.000Z', labels: { 'orbi.deployment': 'new' } } }] }) },
      providers: { listAvailable: async () => ({ providers: [] }) },
      workspaces: { open: async () => ({ agents: { create } }) },
    } } as unknown as PluginHandlerContext;
    const seen = new Map<string, Set<string>>();
    async function rpc<T>(contract: { name: string; input: { parse(input: unknown): unknown }; output: { parse(output: unknown): T } }, input: object = {}) {
      const result = await handlers.get(contract.name)!(contract.input.parse(input), context);
      const serialized = JSON.stringify(result);
      expect(serialized, contract.name).not.toContain(home);
      expect(serialized, contract.name).not.toMatch(/\/home\/|\/tmp\/|CONTROL_TOKEN|CONTROL_STDERR|987654321|"pid"/i);
      const key = 'action' in input ? input.action : 'command' in input ? input.command : null;
      if (typeof key === 'string') {
        if (!seen.has(contract.name)) seen.set(contract.name, new Set());
        seen.get(contract.name)!.add(key);
      }
      return contract.output.parse(result);
    }

    // Build the transcript independently of the stand-ins, including all discovery reads.
    const expected: string[][] = [];
    const versionBatches: [number, number][] = [];
    async function checkCalls() {
      const calls = await host.calls();
      // Only the version reads within one discovery can arrive out of order.
      for (const [start, count] of versionBatches) {
        calls.splice(start, count, ...calls.slice(start, start + count).sort());
      }
      expect(calls).toEqual(expected);
    }
    const gh = (...args: string[]) => ['gh', 'api', ...args];
    const ctl = (...args: string[]) => ['systemctl', '--user', ...args];
    const kit = (...args: string[]) => ['python3', '-B', host.script, ...args, '--json'];
    const orbi = (...args: string[]) => [host.cli('new'), ...args];
    const flags = ['--no-legend', '--no-pager', '--full'];
    function discover(created: boolean, startup = false) {
      const patterns = [...flags, 'orbi*.service', 'orbi*.timer'];
      expected.push(ctl('list-units', '--all', '--type=service,timer', '--plain', ...patterns), ctl('list-unit-files', '--type=service,timer', ...patterns));
      if (startup) expected.push(gh('user'), gh('rate_limit'));
      const ids = created ? ['alpha', 'beta', 'new'] : ['alpha', 'beta'];
      for (const id of ids) expected.push(ctl('show', `orbi-${id}@1.service`, '-p', 'WorkingDirectory', '-p', 'Environment'));
      versionBatches.push([expected.length, ids.length]);
      for (const id of ids) expected.push([host.cli(id), '--version']);
    }
    async function finish(result: { jobId: string } | { refused: string }, match: object) {
      if (!('jobId' in result)) throw new Error(`Job refused: ${result.refused}`);
      let job: Job | undefined;
      await boundedWait(async () => {
        job = (await rpc(jobsList)).find(row => row.id === result.jobId);
        return !!job && job.state !== 'running';
      }, 5000);
      expect(job).toMatchObject({ state: 'succeeded', reason: null, ...match });
      return result.jobId;
    }
    const deploymentId = 'new', repo = 'Acme/new', config = `${home}/new.toml`, dir = `${home}/git/new`;
    const target = { deploymentId };
    const service = (verb: string) => kit(verb, '--repo-dir', dir, '--config', config);
    async function act(input: { action: string; [key: string]: unknown }, argv: string[], result: object) {
      // Completed jobs invalidate discovery. The next deployments.act refreshes it.
      discover(true);
      expected.push(argv);
      return finish(await rpc(deploymentsAct, input), { action: input.action, ...result });
    }
    discover(false, true);
    const initial = (await rpc(deploymentsList)).entries;
    expect(initial.map(e => e.id)).toEqual(['alpha', 'beta']);
    expect(initial.every(e => e.helperInstalled && e.status === 'available')).toBe(true);
    expect(await rpc(githubAccount)).toMatchObject({ state: 'connected', login: 'octo', rest: { remaining: 50 }, graphql: { limit: 100 } });
    const choices = await rpc(deploymentsCandidates);
    expect(choices.repositories).toEqual([{ nameWithOwner: repo, deployed: false, pushedAt: null }]);
    const modelKey = (name: string) => choices.models.find(m => m.model === name)!.key;
    expected.push(gh('user/repos?affiliation=owner,organization_member&sort=pushed&per_page=100'), gh(`repos/${repo}`),
      ['gh', 'repo', 'clone', repo, dir], ['git', '-C', dir, 'remote', 'get-url', 'origin'],
      kit('start', '--repo-dir', dir, '--pi-providers', `${home}/models.json`, '--pi-provider', 'example', '--pi-model', 'small'),
      kit('set', config, 'slots', '2'));
    await finish(await rpc(deploymentsAct, { action: 'create', repo, modelKey: modelKey('small'), slots: 2 }), { action: 'create', phase: 'slots', status: 'applied' });
    for (const [action, status] of [['start', 'started'], ['stop', 'stopped'], ['update', 'updated']]) {
      await act({ ...target, action }, service(action), { status, deploymentId });
    }
    await act({ ...target, action: 'slots', slots: 3 }, kit('set', config, 'slots', '3'), { status: 'applied' });
    await act({ action: 'update_all' }, kit('update', 'all', '--wait-minutes', '50'), { status: 'complete', deployments: [{ deploymentId, repo, status: 'updated' }] });
    await act({ ...target, action: 'model', modelKey: modelKey('large') }, kit('set', config, 'model', 'example/large'), { status: 'applied', model: 'example/large' });
    expected.push(gh(`repos/${repo}/milestones?state=open&per_page=100`));
    expect(await rpc(deploymentsMilestones, target)).toEqual(['Next release']);
    await act({ ...target, action: 'milestone', title: 'Next release' }, orbi('milestone', 'set', '--config', config, 'Next release'), { status: 'applied', title: 'Next release' });
    await act({ ...target, action: 'health' }, service('health'), { health: { state: 'ok', doctor: { state: 'ok' } } });
    await act({ ...target, action: 'notify' }, orbi('notify', 'test', '--config', config), { deploymentId });
    discover(true);
    expect(await rpc(deploymentsAct, { action: 'prune', previewId: 'job-999' })).toEqual({ refused: 'prune_target_changed' });
    expect(refusedCopy.prune_target_changed).toBe('Things changed since the preview. Preview again.');
    expected.push(kit('prune'));
    const previewId = await finish(await rpc(deploymentsAct, { action: 'prune' }), { action: 'prune', candidates: [{ name: 'orbi-old', reason: 'repo_missing' }] });
    await act({ action: 'prune', previewId }, kit('prune', '--apply'), { removed: { units: 1, worktrees: 0 } });
    await checkCalls();

    const selected = { deploymentId, issue: 42 }, path = `repos/${repo}/issues/42`;
    const get = (url: string) => gh('--hostname', 'github.com', '--method', 'GET', '--include', '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2022-11-28', url);
    const comments = get(`${path}/comments?per_page=100&page=1`);
    const post = (url: string, ...args: string[]) => gh('--method', 'POST', url, ...args);
    const updated_at = '2026-12-18T00:00:00Z';
    // Advance the external runner's state between actions (e.g. a live delivery or a new stop).
    async function scene(labels: string[], body = '', reasons: object[] = [], state = 'open') {
      const issue = { number: 42, state, title: 'Tags', body: '', updated_at, labels: labels.map(name => ({ name })) };
      await writeFile(`${home}/scene`, JSON.stringify({ issue, reasons, comments: body ? [{ id: 1, updated_at, user: { login: 'octo' }, body }] : [] }));
    }
    expected.push(post(`repos/${repo}/issues`, '-f', 'title=Tags', '-f', 'body=Find by tag'));
    expect(await rpc(issuesCreate, { ...target, title: 'Tags', body: 'Find by tag', queue: false })).toEqual({ ok: true, issue: 42 });
    const add = (label: string) => post(`${path}/labels`, '-f', `labels[]=${label}`);
    const remove = (label: string) => gh('--method', 'DELETE', `${path}/labels/${label}`);
    const close = (reason: string) => gh('--method', 'PATCH', path, '-f', 'state=closed', '-f', `state_reason=${reason}`);
    const explain = orbi('explain', '42', '--json');
    async function change(action: string, labels: string[], calls: string[][], reasons: object[] = []) {
      await scene(labels, '', reasons, action === 'reopen' ? 'closed' : 'open');
      expected.push(orbi('config', '--json'), get(path), ...calls);
      expect(await rpc(issuesRelabel, { ...selected, action }), action).toEqual({ ok: true });
    }
    await change('queue', [], [add('ai-ready')]);
    await change('unqueue', ['ai-ready'], [remove('ai-ready')]);
    await change('retry', ['ai-blocked'], [comments, get(`repos/${repo}/pulls?state=open&head=Acme:orbi/Acme-new-issue-42`), remove('ai-blocked'), add('ai-ready')]);
    await change('stop', ['ai-in-progress'], [explain, close('not_planned')], [{ code: 'held_by_live_runner', slot: 1 }]);
    await change('drop', ['ai-in-progress', 'ai-ready'], [explain, remove('ai-in-progress'), remove('ai-ready')]);
    await change('hold', ['ai-pr-opened'], [add('ai-blocked')]);
    await change('release', ['ai-pr-opened', 'ai-blocked'], [remove('ai-blocked')]);
    await change('approve', [], [explain, add('ai-human-review')], [{ code: 'scene_human_review_wait' }]);
    await change('unapprove', ['ai-human-review'], [remove('ai-human-review')]);
    await change('priority', [], [add('p0')]);
    await change('unpriority', ['p0'], [remove('p0')]);
    await change('close', [], [explain, close('completed')]);
    await change('reopen', [], [gh('--method', 'PATCH', path, '-f', 'state=open')]);

    const run = '<!-- orbi:run=abcd1234 -->';
    const failure = `${run}\n<!-- orbi:comment=failure -->`;
    for (const [action, value] of [['accept', 'Use REST'], ['decline', 'Not yet'], ['cancel', true]] as const) {
      await scene(['ai-blocked'], `${failure}\n<!-- orbi:question:v1 {"schema":1,"decision_class":"authority","question":{"id":"q1","summary":"API","question":"Which?","kind":"text"}} -->`);
      const answer = { q: 'q1', action, value, by: 'octo', ...(action === 'decline' ? { reason: value } : {}) };
      expected.push(get(path), comments, post(`${path}/comments`, '-f', `body=<!-- orbi:answer:v1 ${JSON.stringify(answer)} -->\n\nAnswered from Paseo: ${value === true ? 'Cancel delivery' : value}`));
      expect(await rpc(issuesAnswer, { ...selected, questionId: 'q1', action, ...(action === 'decline' ? { reason: value } : { value }) })).toEqual({ ok: true });
    }

    const stop = `${run}\n<!-- orbi:clarify-stop:${'a'.repeat(64)} -->`;
    const proposals = {
      amend: `${stop}\n<!-- orbi:suggestion:v1 kind=criteria -->\n- Find tags\n<!-- /orbi/suggestion -->`,
      split: `${stop}\n<!-- orbi:suggestion:v1 kind=split -->\n1. Tags\n   Acceptance: Find tags\n<!-- /orbi/suggestion -->`,
      fix_base: `${failure}\n<!-- orbi:failure:v1 {"schema":1,"outcome":"blocked","reason_code":"base_ci_red","action_code":"requeue","retry_safe":false} -->\n\n<!-- orbi:base-ci-red:v1 {"schema":1,"state":"waiting","base_branch":"main","base_sha":"abc1234","pr":123,"failing_checks":["test"]} -->`,
    };
    for (const [command, proposal] of Object.entries(proposals)) {
      await scene([command === 'fix_base' ? 'ai-blocked' : 'ai-needs-detail'], proposal);
      expected.push(get(path), comments, orbi(command.replace('_', '-'), '--config', config, '--repo', repo, '--issue', '42'), get(path), comments);
      await finish(await rpc(issuesCommand, { ...selected, command }), { action: 'ticket', command, changes: command === 'amend' ? ['## Acceptance', '- Find tags'] : ['#43'] });
    }

    discover(true);
    expected.push(orbi('suggest', '--config', config, '--repo', repo, '--json', '--count', '1'));
    await finish(await rpc(issuesSuggest, { ...target, count: 1 }), { action: 'suggest' });
    const paseo = await rpc(sessionsList, target);
    expect(paseo.sessions).toMatchObject([{ agentId: 'agent-1', issue: null }]);
    expect(await rpc(sessionsStart, { ...target, purpose: 'plan', choiceKey: paseo.choices[0].key })).toEqual({ agentId: 'agent-new' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(await rpc(issuesSuggestions, target)).toMatchObject({ items: [{ issue: 42, title: 'Tags' }] });
    discover(true);
    expected.push(ctl('list-units', 'orbi-new-insights@*.service', '--state=active,activating', '--plain', ...flags),
      ctl('list-unit-files', 'orbi-new*', '--plain', ...flags), service('stop'),
      ctl('disable', '--now', 'orbi-new-insights@1.timer'), ctl('daemon-reload'), ctl('reset-failed', 'orbi-new@*', 'orbi-new-insights@*'));
    discover(false);
    await finish(await rpc(deploymentsAct, { ...target, action: 'remove' }), { action: 'remove', mutated: true });
    discover(false);
    expect((await rpc(deploymentsList)).entries).toEqual(initial);
    await checkCalls();

    expect((await rpc(servicesBoard)).services).toMatchObject([
      { deploymentId: 'alpha', state: 'running', model: { model: 'small' } },
      { deploymentId: 'beta', state: 'running', model: { model: 'large' } },
    ]);
    // The control binaries reject status; both workers must remain visible.
    expect(await rpc(servicesWork)).toMatchObject({ state: 'partial', work: [
      { deploymentId: 'alpha', slot: 1, issue: null }, { deploymentId: 'beta', slot: 1, issue: null },
    ] });
    expect((await host.calls()).slice(expected.length).sort()).toEqual(['alpha', 'beta'].map(id => [host.cli(id), 'status', '--json']));

    // A new action in an existing RPC needs a successful scenario step and a reference row.
    const actions = deploymentsAct.input.options.flatMap(({ shape: { action } }) => 'options' in action ? action.options : [action.value]);
    expect(seen.get(deploymentsAct.name)).toEqual(new Set(actions));
    for (const contract of [issuesAnswer, issuesRelabel]) expect(seen.get(contract.name)).toEqual(new Set(contract.input.shape.action.options));
    expect(seen.get(issuesCommand.name)).toEqual(new Set(issuesCommand.input.shape.command.options));
    const reference = (await readFile('ORBI-API.md', 'utf8')).split('## 0. Control reference')[1].split('\n## ')[0];
    for (const [name, controls] of seen) {
      for (const control of controls) expect(reference).toContain(`| \`${name}\` \`${control}\` `);
    }
  } finally {
    await dispose?.();
    vi.unstubAllEnvs();
    await data.cleanup();
  }
}
