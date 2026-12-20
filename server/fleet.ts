import type { ConfigRepository } from './config';
import { ReadError, type ReadPorts } from './read-ports';
import type { Observation, Problem } from '../shared/common';
import { DeploymentConfig, type FleetSnapshot, type UnitSnapshot } from '../shared/fleet';

const problem = (source: Problem['source'], error?: unknown): Problem => ({
  source, code: error instanceof ReadError ? error.code : 'read_failed',
});
const known = (value: string | undefined, values: string[]) => value && values.includes(value) ? value : null;
const trigger = (value: string | undefined) => value && /^[A-Z][a-z]{2} \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})? [A-Za-z0-9_+:/-]{1,32}$/.test(value) ? value : null;
function emptyUnit(id: string): UnitSnapshot {
  return { id, loadState: null, activeState: null, subState: null, unitFileState: null, result: null, lastTrigger: null, nextTrigger: null, problems: [] };
}
function parseUnit(id: string, output: string): UnitSnapshot {
  const fields = new Map<string, string>();
  for (const line of output.split('\n')) {
    const equal = line.indexOf('=');
    if (equal > 0) fields.set(line.slice(0, equal), line.slice(equal + 1));
  }
  const unit = emptyUnit(id);
  // Id is checked against the server-authorized name, never trusted as a new identity.
  if (fields.has('Id') && fields.get('Id') !== id) {
    unit.problems.push(problem('systemd')); return unit;
  }
  unit.loadState = known(fields.get('LoadState'), ['loaded', 'not-found', 'bad-setting', 'error', 'masked', 'merged', 'stub']);
  unit.activeState = known(fields.get('ActiveState'), ['active', 'reloading', 'inactive', 'failed', 'activating', 'deactivating', 'maintenance', 'refreshing']);
  unit.subState = known(fields.get('SubState'), ['waiting', 'running', 'elapsed', 'dead', 'exited', 'failed', 'start-pre', 'start', 'start-post', 'auto-restart', 'auto-restart-queued', 'stop', 'stop-sigterm', 'stop-sigkill', 'stop-post', 'final-sigterm', 'final-sigkill', 'reload', 'reload-signal', 'reload-notify', 'cleaning', 'condition']);
  unit.unitFileState = known(fields.get('UnitFileState'), ['enabled', 'enabled-runtime', 'linked', 'linked-runtime', 'alias', 'masked', 'masked-runtime', 'static', 'disabled', 'indirect', 'generated', 'transient', 'bad']);
  unit.result = known(fields.get('Result'), ['success', 'resources', 'timeout', 'exit-code', 'signal', 'core-dump', 'watchdog', 'start-limit-hit', 'protocol', 'oom-kill', 'exec-condition', 'assert', 'condition', 'trigger-limit-hit']);
  unit.lastTrigger = trigger(fields.get('LastTriggerUSec'));
  unit.nextTrigger = trigger(fields.get('NextElapseUSecRealtime'));
  if (!unit.loadState || unit.loadState === 'not-found' || !unit.activeState || !unit.subState) unit.problems.push(problem('systemd'));
  return unit;
}

export async function readFleet(repository: ConfigRepository, ports: Pick<ReadPorts, 'clock' | 'status' | 'process'>, input: { deploymentId: string }): Promise<Observation<FleetSnapshot>> {
  const deployment = repository.resolve(input.deploymentId);
  const data: FleetSnapshot = {
    deploymentId: deployment.id, repo: deployment.repo, profile: deployment.adapter,
    configuredCapacity: deployment.capacity, units: [], status: null,
  };
  const problems: Problem[] = [];
  let successfulSources = 0;
  const prefix = deployment.unitName === null ? 'orbi' : `orbi-${deployment.unitName}`;
  for (let slot = 1; slot <= deployment.capacity; slot++) {
    for (const unit of ['timer', 'service'] as const) {
      const id = `${prefix}@${slot}.${unit}`;
      let snapshot = emptyUnit(id);
      try {
        snapshot = parseUnit(id, await ports.process(deployment.id, { kind: 'systemctl-show', slot, unit }));
        if (!snapshot.problems.length) successfulSources++;
      } catch (error) { snapshot.problems.push(problem('systemd', error)); }
      data.units.push(snapshot); problems.push(...snapshot.problems);
    }
  }
  const status = await ports.status.read(deployment.id);
  data.status = status.data;
  problems.push(...status.problems);
  if (status.data) successfulSources++;
  const now = ports.clock().toISOString();
  return {
    state: status.state === 'stale' ? 'stale' : !problems.length ? 'available' : successfulSources ? 'partial' : 'unavailable',
    observedAt: now, lastSuccessfulAt: status.lastSuccessfulAt ?? (successfulSources ? now : null), data,
    problems: problems.filter((p, i) => problems.findIndex(other => other.source === p.source && other.code === p.code) === i),
  };
}

const pathKeys = new Set(['repo_dir', 'deploy_home', 'workspace_root', 'config']);
const maskPath = (value: string) => /^(?:[a-z]:)?[\\/]/i.test(value) ? 'set' : value;

export async function effectiveConfig(repository: Pick<ConfigRepository, 'resolve'>, cli: ReadPorts['orbi'], id: string, manualRefresh = false) {
  const { repo } = repository.resolve(id);
  const result = await cli.run(id, { kind: 'config' }, [1], { manualRefresh });
  if (!result.ok) throw new Error(result.problem.code);
  const rows = result.data.repositories;
  const matches = Array.isArray(rows) ? rows.filter(row => row?.repo === repo) : [];
  const parsed = DeploymentConfig.safeParse(matches.length === 1 ? matches[0] : null);
  if (!parsed.success) throw new Error('invalid_response');
  return parsed.data;
}

export async function readDeploymentConfig(repository: ConfigRepository, cli: ReadPorts['orbi'], id: string, manualRefresh = false) {
  const config = await effectiveConfig(repository, cli, id, manualRefresh);
  // Only the selected repository's documented fields leave the daemon.
  for (const [key, setting] of Object.entries(config.keys)) {
    if ('host' in setting) {
      if (key !== 'context_files') throw new Error('invalid_response');
      setting.host = setting.host.map(maskPath);
      setting.repository = setting.repository.map(maskPath);
    } else if (pathKeys.has(key)) setting.value = setting.value ? 'set' : 'unset';
    else if (Array.isArray(setting.value)) {
      for (const [index, item] of setting.value.entries()) {
        if (typeof item === 'string') setting.value[index] = maskPath(item);
        else if (key === 'pi_extensions') item.source = maskPath(item.source);
        else throw new Error('invalid_response');
      }
    } else if (typeof setting.value === 'string') setting.value = maskPath(setting.value);
  }
  return config;
}
