import type { InventoryGroup, InventoryUnit, ServiceInventory } from './services';

export type ServiceState = 'running' | 'failed' | 'idle' | 'stopped' | 'unknown';
const working = ['active', 'activating', 'reloading', 'refreshing', 'deactivating'];

export const isTemplate = (unit: InventoryUnit) => /@\.(service|timer)$/.test(unit.id);
export const isFailed = (unit: InventoryUnit | undefined) => unit?.runtime != null && (unit.runtime.activeState === 'failed' || unit.runtime.subState === 'failed');
export const isWorking = (unit: InventoryUnit) => unit.kind === 'service' && unit.runtime !== null && working.includes(unit.runtime.activeState);
export const isScheduled = (unit: InventoryUnit) => unit.kind === 'timer' && !isFailed(unit) && unit.runtime?.activeState === 'active';
export const instancesOf = (group: InventoryGroup) => group.units.filter(unit => !unit.auxiliary && !isTemplate(unit));

export const runtimeComplete = ({ sources }: Pick<ServiceInventory, 'sources'>) =>
  sources.some(({ source, state }) => source === 'runtime' && state === 'complete');

export function serviceState(group: InventoryGroup, complete: boolean): { state: ServiceState; interrupted: boolean } {
  const units = instancesOf(group);
  const is = (state: ServiceState, interrupted = false) => ({ state, interrupted });
  if (units.some(isWorking)) return is('running');
  const scheduled = units.some(isScheduled);
  const failedWorker = units.some(unit => unit.kind === 'service' && isFailed(unit));
  // A failed worker without an active schedule is a stopped service, not a current failure.
  if (units.some(unit => unit.kind === 'timer' && isFailed(unit)) || (failedWorker && scheduled)) return is('failed');
  if (scheduled) return is('idle');
  const unclear = units.some(({ runtime }) => runtime && (runtime.loadState !== 'loaded' || ['maintenance', 'unknown'].includes(runtime.activeState)));
  return !complete || unclear ? is('unknown') : is('stopped', failedWorker);
}
