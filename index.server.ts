import type { PluginServerContext } from '@getpaseo/plugin/server';
import { deploymentsList, type Observation } from './shared/common';
import { deploymentsConfig, fleetRead } from './shared/fleet';
import { readDeploymentConfig, readFleet } from './server/fleet';
import { ConfigRepository } from './server/config';
import { ReadPorts } from './server/read-ports';
import { createGithubAccount } from './server/github-account';
import { githubAccount } from './shared/github-account';
import { GitHubReader } from './server/github';
import { issuesList, issuesGet, issuesExplain, Explanation } from './shared/issues';
import { runsList, runsRead } from './shared/runs';
import { RunsReader } from './server/runs';
import { blockersList, blockersRead } from './shared/blockers';
import { attentionList } from './shared/attention';
import { AttentionReader } from './server/attention';
import { BlockersReader } from './server/blockers';
import { servicesInventory } from './shared/services';
import { servicesControl } from './shared/service-control';
import { createServiceInventory } from './server/service-inventory';
import { createServiceControl, executeControl } from './server/service-control';
import { workspaceShortcutStatus } from './shared/workspace-shortcut';

export default function contribute(server: PluginServerContext) {
  // Read the environment once, not per RPC or poll. No environment values are logged.
  const lifetime = new AbortController();
  const repository = ConfigRepository.load(process.env.PASEO_ORBI_CONFIG, lifetime.signal);
  const ports = repository.then(config => new ReadPorts(config));
  server.handle(githubAccount, createGithubAccount(ports, lifetime.signal));
  // Startup-only opt-in: a later environment change never enables disclosure.
  const inventoryEnabled = process.env.PASEO_ORBI_HOST_INVENTORY === '1';
  // One host-level snapshot for the plugin process, shared by every caller.
  const inventory = Promise.all([repository, ports]).then(([config, reads]) => createServiceInventory({
    enabled: inventoryEnabled, claims: () => config.unitClaims(), port: reads,
    // Revocation ends the grant: disabling/removing/reloading this plugin or
    // stopping the daemon aborts it, discarding cached and in-flight results.
    signal: lifetime.signal,
  }));
  const github = Promise.all([repository, ports]).then(([config, reads]) => new GitHubReader(config, reads));
  const runs = Promise.all([repository, ports, github]).then(([config, reads, reports]) => new RunsReader(config, reads, reports));
  const blockers = Promise.all([repository, github, ports]).then(([config, reader, reads]) => new BlockersReader(config, reader, reads));
  const attention = Promise.all([github, ports]).then(([reader, reads]) => new AttentionReader(reader, () => reads.clock()));
  server.handle(attentionList, async input => (await attention).list(input));
  server.handle(blockersList, async input => (await blockers).list(input));
  server.handle(blockersRead, async input => (await blockers).read(input));
  server.handle(deploymentsList, async () => (await repository).catalog());
  server.handle(deploymentsConfig, async input => readDeploymentConfig(await repository, (await ports).orbi, input.deploymentId, input.manualRefresh));
  server.handle(servicesInventory, async input => (await inventory)(input));
  // Operator-granted service controls. Authorization is the explicit startup
  // grant in the operator config; the pinned host supplies no authenticated
  // actor, which the result records as null instead of inventing one. The
  // action runs through a separate mutation adapter, and its resulting state is
  // re-read through the existing bounded read port.
  const control = Promise.all([repository, ports, inventory]).then(([config, reads, serviceInventory]) => createServiceControl({
    repository: config, signal: lifetime.signal, actor: null,
    // A successful action discards the snapshot read before it, so the next
    // Refresh services or poll reads the host again.
    onSucceeded: () => serviceInventory.invalidate(),
    port: {
      now: () => new Date(),
      run: (argv, timeoutMs) => executeControl(argv, timeoutMs),
      show: async (deploymentId, slot) => reads.process(deploymentId, { kind: 'systemctl-show', slot, unit: 'service' }),
    },
  }));
  server.handle(servicesControl, async input => (await control)(input));
  server.handle(workspaceShortcutStatus, async input => (await ports).shortcut(input.deploymentId));
  server.handle(issuesList, async input => (await github).listIssues(input.deploymentId, input.page, input.state, input.label ?? null));
  server.handle(issuesGet, async input => (await github).getIssue(input.deploymentId, input.issue));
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
  return async () => { lifetime.abort(); await (await ports).dispose(); };
}
