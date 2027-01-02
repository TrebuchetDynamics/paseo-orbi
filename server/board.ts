import type { Board, Work } from '../shared/board';
import type { Problem } from '../shared/common';
import { instancesOf, isWorking, runtimeComplete, serviceState } from '../shared/service-state';
import type { ServiceInventory } from '../shared/services';
import type { ConfigRepository } from './config';

function snapshot(inventory: ServiceInventory, observedAt: string, problems: Problem[]): Omit<Work, 'work'> {
  return {
    observedAt,
    state: inventory.state === 'complete' ? 'available' : inventory.state === 'partial' ? 'partial' : 'unavailable',
    problems,
  };
}

export async function readBoard(config: ConfigRepository, manual = false): Promise<Board> {
  const { inventory, setups, deployments, problems } = await config.board(manual);
  const codes = new Set(inventory.problems.map(({ code }) =>
    code === 'malformed_record' || code === 'row_limit' ? 'incomplete' : code));
  const result = snapshot(inventory, inventory.observedAt ?? config.ports.clock().toISOString(), Array.from(codes, code => ({ source: 'systemd', code })));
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

export async function readWork(config: ConfigRepository, source: ServiceInventory | (() => Promise<ServiceInventory>)): Promise<Work> {
  // Start one budget before discovery. Overview already has its inventory.
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 20_000); });
  try {
    const inventory = typeof source === 'function' ? await Promise.race([source(), deadline]) : source;
    if (!inventory) return { state: 'unavailable', observedAt: config.ports.clock().toISOString(), work: [],
      problems: [{ source: 'config', code: 'deadline' }] };

    const groups = await Promise.all(inventory.groups.map(async group => {
      const { deploymentId } = group;
      if (group.association !== 'matched' || !deploymentId) return null;
      const workers = instancesOf(group).filter(isWorking);
      if (!workers.length) return null;
      const { repo } = config.resolve(deploymentId);
      const read = config.ports.status.read(deploymentId).catch(() => ({
        state: 'unavailable' as const, problems: [{ source: 'orbi', code: 'process_failed' } satisfies Problem],
      }));
      return { deploymentId, repo, workers, status: await Promise.race([read, deadline]) };
    }));

    const now = config.ports.clock();
    const result = snapshot(inventory, now.toISOString(), inventory.state === 'complete' ? [] : [{ source: 'systemd', code: 'incomplete' }]);
    const work: Work['work'] = [];
    for (const group of groups) {
      if (!group) continue;
      const { deploymentId, repo, workers, status } = group;
      const problems = status?.problems.filter(p => p.code !== 'process_limit') ?? [];
      for (const problem of problems) {
        result.state = 'partial';
        if (!result.problems.some(p => p.source === problem.source && p.code === problem.code)) result.problems.push(problem);
      }
      const data = status?.state === 'available' ? status.data : config.ports.status.recentSuccess(deploymentId, repo, now);
      const read = data ? 'done' : problems.length ? 'failed' : 'reading';
      for (const worker of workers) {
        const slot = Number(worker.id.match(/@([1-9]\d*)\.service$/)?.[1]);
        if (!slot) continue;
        const held = data?.slots.find(s => s.slot === slot && s.held && (!s.repo || s.repo === repo));
        const issue = data && held ? data.active.find(i => i.number === held.issue)
          ?? (data.confirmed?.number === held.issue ? data.confirmed : null) : null;
        let activity: Work['work'][number]['activity'] = null;
        for (const { kind, at } of issue?.observations ?? []) {
          if (kind && (!activity?.at || (at && Date.parse(at) >= Date.parse(activity.at)))) activity = { kind, at };
        }
        work.push({ deploymentId, slot, read, issue: issue ? { number: issue.number, title: issue.title } : null, activity });
      }
    }
    return { ...result, work };
  } finally { clearTimeout(timer); }
}
