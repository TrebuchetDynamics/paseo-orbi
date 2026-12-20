import type { PluginServerContext } from '@getpaseo/plugin/server';
import { deploymentsList, type Observation } from './shared/common';
import { deploymentsConfig, fleetRead } from './shared/fleet';
import { readDeploymentConfig, readFleet } from './server/fleet';
import { ConfigRepository } from './server/config';
import { createGithubAccount } from './server/github-account';
import { githubAccount } from './shared/github-account';
import { GitHubReader } from './server/github';
import { issuesList, issuesGet, issuesAnswer, issuesCreate, issuesRelabel, issuesExplain, Explanation } from './shared/issues';
import { runsList, runsRead } from './shared/runs';
import { RunsReader } from './server/runs';
import { blockersList, blockersRead } from './shared/blockers';
import { attentionList } from './shared/attention';
import { AttentionReader } from './server/attention';
import { BlockersReader } from './server/blockers';
import { servicesInventory } from './shared/services';
import { candidates } from './server/create-deployment';
import { deploymentsCandidates, deploymentsAct, jobsList } from './shared/jobs';
import { Jobs } from './server/jobs';
import { workspaceShortcutStatus } from './shared/workspace-shortcut';

export default function contribute(server: PluginServerContext) {
  const lifetime = new AbortController();
  const config = new ConfigRepository(lifetime.signal);
  const ports = Promise.resolve(config.ports);
  server.handle(githubAccount, createGithubAccount(ports, lifetime.signal));
  const repository = config.refresh().then(() => config);
  const github = Promise.all([repository, ports]).then(([config, reads]) => new GitHubReader(config, reads));
  const runs = Promise.all([repository, ports, github]).then(([config, reads, reports]) => new RunsReader(config, reads, reports));
  const blockers = Promise.all([repository, github, ports]).then(([config, reader, reads]) => new BlockersReader(config, reader, reads));
  const attention = Promise.all([github, ports]).then(([reader, reads]) => new AttentionReader(config, reader, () => reads.clock()));
  server.handle(attentionList, async input => (await attention).list(input));
  server.handle(blockersList, async input => (await blockers).list(input));
  server.handle(blockersRead, async input => (await blockers).read(input));
  server.handle(deploymentsList, async input => {
    await config.refresh(input?.manualRefresh === true);
    return config.catalog();
  });
  server.handle(deploymentsConfig, async input => readDeploymentConfig(await repository, (await ports).orbi, input.deploymentId, input.manualRefresh));
  server.handle(servicesInventory, async input => config.services(input.manualRefresh));
  const jobs = new Jobs(config);
  server.handle(deploymentsCandidates, async () => {
    await config.refresh(false);
    return candidates(config);
  });
  server.handle(deploymentsAct, async input => {
    await config.refresh(false);
    return jobs.act(input);
  });
  server.handle(jobsList, async input => jobs.list(input.deploymentId));
  server.handle(workspaceShortcutStatus, async input => (await repository).ports.shortcut(input.deploymentId));
  server.handle(issuesList, async input => (await github).listIssues(input.deploymentId, input.page, input.state, input.label ?? null));
  server.handle(issuesGet, async input => (await github).getIssue(input.deploymentId, input.issue));
  server.handle(issuesAnswer, async input => (await github).answer(input));
  server.handle(issuesCreate, async input => (await github).create(input));
  server.handle(issuesRelabel, async ({ deploymentId, issue, action }) => (await github).relabel(deploymentId, issue, action));
  server.handle(issuesExplain, async ({ deploymentId, issue, manualRefresh }): Promise<Observation<Explanation>> => {
    const repo = (await repository).resolve(deploymentId).repo;
    const reads = await ports;
    const result = await reads.orbi.run(deploymentId, { kind: 'explain', issue }, [3], { manualRefresh });
    const observedAt = reads.clock().toISOString();
    if (result.ok && result.data.repo === repo && (result.data.issue as { number?: unknown } | null)?.number === issue) {
      const parsed = Explanation.safeParse(result.data);
      if (parsed.success) return { state: 'available', observedAt, lastSuccessfulAt: observedAt, data: parsed.data, problems: [] };
    }
    return { state: 'unavailable', observedAt, lastSuccessfulAt: null, data: null,
      problems: [result.ok ? { source: 'orbi', code: 'invalid_response' } : result.problem] };
  });
  server.handle(fleetRead, async input => readFleet(await repository, await ports, input));
  server.handle(runsList, async input => (await runs).list(input));
  server.handle(runsRead, async input => (await runs).read(input));
  return async () => { lifetime.abort(); jobs.shutdown(); await (await ports).dispose(); };
}
