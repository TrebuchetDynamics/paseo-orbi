import type { Board, Work } from '../shared/board';
import type { Problem } from '../shared/common';
import { instancesOf, isWorking, runtimeComplete, serviceState } from '../shared/service-state';
import type { ServiceInventory } from '../shared/services';
import type { ConfigRepository } from './config';

function snapshot(config: ConfigRepository, inventory: ServiceInventory, problems: Problem[]): Omit<Work, 'work'> {
  return {
    observedAt: inventory.observedAt ?? config.ports.clock().toISOString(),
    state: inventory.state === 'complete' ? 'available' : inventory.state === 'partial' ? 'partial' : 'unavailable',
    problems,
  };
}

export async function readBoard(config: ConfigRepository, manual = false): Promise<Board> {
  const { inventory, setups, deployments, problems } = await config.board(manual);
  const codes = new Set(inventory.problems.map(({ code }) =>
    code === 'malformed_record' || code === 'row_limit' ? 'incomplete' : code));
  const result = snapshot(config, inventory, Array.from(codes, code => ({ source: 'systemd', code })));
  result.problems.push(...problems);
  if (problems.length && result.state === 'available') result.state = 'partial';
  const complete = runtimeComplete(inventory);
  const services: Board['services'] = inventory.groups.filter(group => group.kind === 'runner-family').map(group => {
    const entry = setups.get(group.label);
    const deployment = entry?.entryId ? deployments.get(entry.entryId) : undefined;
    const pi = deployment?.pi;
    if (!entry && result.state === 'available') result.state = 'partial';
    return { deploymentId: deployment?.id ?? null, group: group.label, label: entry?.label ?? group.label,
      repo: entry?.repo ?? null, setup: entry?.setup ?? 'unknown', ...serviceState(group, complete),
      capacity: deployment?.capacity ?? null, model: pi ? { provider: pi.provider, model: pi.model, thinking: pi.thinking ?? null } : null };
  });
  return { ...result, services };
}

export async function readWork(config: ConfigRepository, inventory: ServiceInventory): Promise<Work> {
  const result = snapshot(config, inventory, inventory.state === 'complete' ? [] : [{ source: 'systemd', code: 'incomplete' }]);
  const groups = await Promise.all(inventory.groups.map(async (group): Promise<Work['work']> => {
    const { deploymentId } = group;
    if (group.association !== 'matched' || !deploymentId) return [];
    const workers = instancesOf(group).filter(isWorking);
    if (!workers.length) return [];
    const { repo } = config.resolve(deploymentId);
    const status = await config.ports.status.read(deploymentId).catch(() => ({
      state: 'unavailable' as const, problems: [{ source: 'orbi', code: 'process_failed' } satisfies Problem],
    }));
    const data = status.state === 'available' ? status.data : null;
    if (!data) {
      result.state = 'partial';
      for (const problem of status.problems) {
        if (!result.problems.some(p => p.source === problem.source && p.code === problem.code)) result.problems.push(problem);
      }
      return workers.flatMap(worker => {
        const slot = worker.id.match(/@([1-9]\d*)\.service$/)?.[1];
        return slot ? [{ deploymentId, slot: Number(slot), issue: null, activity: null }] : [];
      });
    }
    return data.slots.filter(slot => slot.held && (!slot.repo || slot.repo === repo)).map(slot => {
      const issue = data.active.find(i => i.number === slot.issue) ?? (data.confirmed?.number === slot.issue ? data.confirmed : null);
      let activity: Work['work'][number]['activity'] = null;
      for (const { kind, at } of issue?.observations ?? []) {
        if (kind && (!activity?.at || (at && Date.parse(at) >= Date.parse(activity.at)))) activity = { kind, at };
      }
      return { deploymentId, slot: slot.slot, issue: issue ? { number: issue.number, title: issue.title } : null, activity };
    });
  }));
  return { ...result, work: groups.flat() };
}
