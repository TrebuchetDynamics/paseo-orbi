import type { PluginServerContext } from '@getpaseo/plugin/server';
import { deploymentsList } from './shared/common';
import { deploymentsConfig, fleetRead } from './shared/fleet';
import { readDeploymentConfig, readFleet } from './server/fleet';
import { ConfigRepository } from './server/config';
import { createGithubAccount } from './server/github-account';
import { githubAccount } from './shared/github-account';
import { GitHubReader } from './server/github';
import { issuesList, issuesSearch, issuesGet, issuesAnswer, issuesCreate, issuesRelabel, issuesExplain } from './shared/issues';
import { runsList, runsRead } from './shared/runs';
import { RunsReader } from './server/runs';
import { blockersList, blockersRead } from './shared/blockers';
import { homeOverview } from './shared/overview';
import { attentionList } from './shared/attention';
import { OverviewReader } from './server/overview';
import { AttentionReader } from './server/attention';
import { BlockersReader } from './server/blockers';
import { servicesBoard, servicesWork } from './shared/board';
import { readBoard, readWork } from './server/board';
import { servicesInventory } from './shared/services';
import { candidates } from './server/create-deployment';
import { deploymentsMilestones, deploymentsCandidates, deploymentsAct, issuesCommand, issuesSuggest, issuesSuggestions, jobsList } from './shared/jobs';
import { Jobs } from './server/jobs';
import { sessionsList, sessionsStart } from './shared/sessions';
import { Sessions } from './server/sessions';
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
  const overview = github.then(reader => new OverviewReader(config, reader));
  server.handle(homeOverview, async input => (await overview).read(input.manualRefresh));
  server.handle(blockersList, async input => (await blockers).list(input));
  server.handle(blockersRead, async input => (await blockers).read(input));
  server.handle(deploymentsList, async input => {
    await config.refresh(input?.manualRefresh === true);
    return config.catalog();
  });
  server.handle(deploymentsConfig, async input => readDeploymentConfig(await repository, (await ports).orbi, input.deploymentId, input.manualRefresh));
  server.handle(servicesBoard, input => readBoard(config, input.manualRefresh));
  server.handle(servicesWork, async input => readWork(config, await config.services(input.manualRefresh)));
  server.handle(servicesInventory, async input => config.services(input.manualRefresh));
  const jobs = new Jobs(config);
  server.handle(deploymentsMilestones, async input => (await ports).milestones(input.deploymentId));
  server.handle(deploymentsCandidates, async input => {
    await config.refresh(false);
    return candidates(config, input.modelsOnly);
  });
  server.handle(deploymentsAct, async input => {
    await config.refresh(false);
    return jobs.act(input);
  });
  server.handle(jobsList, async input => jobs.list(input.deploymentId));
  server.handle(issuesSuggest, async ({ deploymentId, count }) => {
    await config.refresh(false);
    return jobs.suggest(deploymentId, count);
  });
  server.handle(issuesSuggestions, async ({ deploymentId }) => {
    await repository;
    return jobs.suggestions(deploymentId);
  });
  const sessions = new Sessions(config);
  server.handle(sessionsList, async ({ deploymentId }, { paseo }) => {
    await repository;
    return sessions.list(deploymentId, paseo);
  });
  server.handle(sessionsStart, async (input, { paseo }) => {
    await config.refresh(false);
    return sessions.start(input, paseo);
  });
  server.handle(workspaceShortcutStatus, async input => (await repository).ports.shortcut(input.deploymentId));
  server.handle(issuesList, async input => (await github).listIssues(input.deploymentId, input.page, input.state, input.label ?? null));
  server.handle(issuesSearch, async input => (await github).searchIssues(input.deploymentId, input.text));
  server.handle(issuesGet, async input => (await github).getIssue(input.deploymentId, input.issue));
  server.handle(issuesCommand, async input => jobs.ticket(input, await github));
  server.handle(issuesAnswer, async input => {
    const result = await (await github).answer(input);
    if (result.ok) (await overview).invalidate();
    return result;
  });
  server.handle(issuesCreate, async input => (await github).create(input));
  server.handle(issuesRelabel, async ({ deploymentId, issue, action }) => (await github).relabel(deploymentId, issue, action));
  server.handle(issuesExplain, async ({ deploymentId, issue, manualRefresh }) => (await github).explain(deploymentId, issue, manualRefresh));
  server.handle(fleetRead, async input => readFleet(await repository, await ports, input));
  server.handle(runsList, async input => (await runs).list(input));
  server.handle(runsRead, async input => (await runs).read(input));
  return async () => { lifetime.abort(); jobs.shutdown(); await (await ports).dispose(); };
}
