import type { InventoryGroup, InventoryUnit } from '../shared/services';

export const isFailed = (unit: InventoryUnit | undefined) => unit?.runtime != null && (unit.runtime.activeState === 'failed' || unit.runtime.subState === 'failed');
export const compareSlots = (left: string, right: string) => {
  const a = left.replace(/^0+/, '') || '0', b = right.replace(/^0+/, '') || '0';
  return a.length - b.length || a.localeCompare(b) || left.localeCompare(right);
};
export const slotOf = (group: InventoryGroup, unit: InventoryUnit) => {
  const match = /^(.*)@(\d+)\.(service|timer)$/.exec(unit.id);
  return match && match[1] === group.label ? match[2] : null;
};
// Collapsed rows name the first observed failure. A numbered slot is only
// claimed by exact family identity; otherwise the observed unit kind is named.
const failedUnits = (group: InventoryGroup) => group.units
  .filter(unit => !unit.auxiliary && isFailed(unit))
  .map(unit => ({ slot: slotOf(group, unit), kind: unit.kind === 'service' ? 'Worker' : 'Timer' }))
  .sort((left, right) => left.slot === null ? (right.slot === null ? 0 : 1) : right.slot === null ? -1 : compareSlots(left.slot, right.slot));
function failureSummary(group: InventoryGroup): string | null {
  const failures = failedUnits(group);
  if (failures.length === 0) return null;
  const first = failures[0];
  const label = first.slot === null ? `${first.kind} failed` : `Slot ${first.slot} · ${first.kind} failed`;
  return failures.length === 1 ? label : `${label} · +${failures.length - 1} more`;
}
// A numeric slot has two subjects: the worker that runs a delivery and the timer
// that schedules the check. Both are named in reading order, and a fact about one
// never implies a fact about the other.
export function slotState(unit: InventoryUnit | undefined, timer = false): string {
  const subject = timer ? 'Timer' : 'Worker';
  const runtime = unit?.runtime;
  if (!runtime) return `${subject} not observed`;
  if (isFailed(unit)) return `${subject} failed`;
  if (runtime.loadState === 'not-found') return `${subject} not found`;
  if (runtime.loadState !== 'loaded') return `${subject} load ${runtime.loadState} · ${runtime.activeState}/${runtime.subState}`;
  if (runtime.activeState === 'inactive' && runtime.subState === 'dead') return `${subject} idle`;
  if (runtime.activeState === 'active' && runtime.subState === (timer ? 'waiting' : 'running')) return timer ? 'Timer waiting' : 'Worker running';
  return `${subject} ${runtime.activeState}/${runtime.subState}`;
}

export const isTemplate = (unit: InventoryUnit) => /@\.(service|timer)$/.test(unit.id);

// Only a running service instance counts as a worker. A schedule, an
// installed template or an active/exited process is not a running worker.
export function serviceHealth(group: InventoryGroup) {
  const instances = group.units.filter(unit => !unit.auxiliary && !isTemplate(unit));
  const workers = instances.filter(unit => unit.kind === 'service');
  const timers = instances.filter(unit => unit.kind === 'timer');
  const running = workers.filter(({ runtime }) => runtime?.activeState === 'active' && runtime.subState === 'running').length;
  const idle = workers.filter(({ runtime }) => runtime?.loadState === 'loaded' && runtime.activeState === 'inactive' && runtime.subState === 'dead').length;
  const active = timers.filter(unit => unit.runtime?.activeState === 'active' && !isFailed(unit)).length;
  const waiting = timers.some(({ runtime }) => runtime?.activeState === 'active' && runtime.subState === 'waiting');
  const failure = failureSummary(group);
  const templatesOnly = !instances.length && group.units.length > 0;
  const badge = failure ? { text: 'Failed', tone: 'attention' } as const
    : running ? { text: 'Running', tone: 'running' } as const
    : idle && idle === workers.length ? { text: 'Idle', tone: 'ok' } as const
    : waiting ? { text: 'Waiting', tone: 'waiting' } as const
    : { text: templatesOnly ? 'Templates' : 'Unknown / transitional', tone: 'muted' } as const;
  const facts: string[] = [];
  if (templatesOnly) facts.push('Templates installed · No running instance observed');
  else if (workers.length <= 1 && timers.length <= 1 && (!workers.length || !timers.length || slotOf(group, workers[0]) === slotOf(group, timers[0]))) {
    if (workers.length) facts.push(slotState(workers[0]));
    if (timers.length) facts.push(slotState(timers[0], true));
  } else {
    if (running) facts.push(`${running} worker${running === 1 ? '' : 's'} running`);
    if (idle) facts.push(running ? `${idle} idle` : `${idle} worker${idle === 1 ? '' : 's'} idle`);
    if (active && !(idle && running && active === workers.length)) facts.push(`${active} timer${active === 1 ? '' : 's'} active`);
  }
  const summary = facts.join(' · ') || (failure ? 'Failure observed' : 'Activity unknown');
  return { badge, summary, failure, rank: failure ? 0 : running ? 1 : waiting ? 2 : 3 };
}
