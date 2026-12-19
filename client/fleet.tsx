import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { PluginClientContext, PluginScreenProps } from '@getpaseo/plugin/client';
import { useRpc } from '@getpaseo/plugin/client';
import { Text, View } from 'react-native';
import { type DeploymentCatalog, Problem } from '../shared/common';
import { deploymentsConfig, fleetRead, type FleetSnapshot, type SettingValue } from '../shared/fleet';
import { ActionButton } from './action-button';
import { ObservationView, useObservationQuery } from './observation';
import { WorkspaceShortcut } from './workspace-shortcut';
import { formatLocalTime } from './time';

type Props = PluginScreenProps & { openScreen: PluginClientContext['openScreen'] };
type Entry = DeploymentCatalog['entries'][number];
type Unit = FleetSnapshot['units'][number];

// A slot's timer and its one-shot worker are separate units. They are paired by
// the numeric instance in each observed unit ID, never by response order, and a
// unit that does not match exactly one known instance stays visible unpaired.
const instanceId = /^(.*)@([1-9]\d*)\.(service|timer)$/;
function slots(units: readonly Unit[]) {
  const groups = new Map<string, { key: string; prefix: string; slot: number; service: Unit | null; timer: Unit | null }>();
  const unpaired: Unit[] = [];
  for (const unit of units) {
    const match = instanceId.exec(unit.id);
    if (!match) { unpaired.push(unit); continue; }
    const key = `${match[1]}@${match[2]}`;
    const group = groups.get(key) ?? { key, prefix: match[1], slot: Number(match[2]), service: null, timer: null };
    if (match[3] === 'service' && group.service === null) group.service = unit;
    else if (match[3] === 'timer' && group.timer === null) group.timer = unit;
    else { unpaired.push(unit); continue; }
    groups.set(key, group);
  }
  // Numeric instance order; a mixed snapshot only ever arrives from one prefix.
  const ordered = [...groups.values()].sort((left, right) => left.slot - right.slot || (left.prefix < right.prefix ? -1 : left.prefix > right.prefix ? 1 : 0));
  return { ordered, unpaired };
}
// Missing or unreadable facts stay unknown/not found. Only both readable runtime
// fields may read as a state, and unfamiliar or transitional pairs stay verbatim.
function observed(unit: Unit | null) {
  if (unit === null) return null;
  if (unit.loadState === 'not-found') return 'not found' as const;
  if (unit.activeState === null || unit.subState === null) return null;
  return { active: unit.activeState, sub: unit.subState };
}
function workerState(unit: Unit | null) {
  const state = observed(unit);
  if (state === null) return 'unknown';
  if (state === 'not found') return state;
  if (state.active === 'failed' || state.sub === 'failed') return 'failed';
  if (state.active === 'active' && state.sub === 'running') return 'running';
  if (state.active === 'inactive' && state.sub === 'dead') return 'idle';
  return `${state.active}/${state.sub}`;
}
function timerState(unit: Unit | null) {
  const state = observed(unit);
  if (state === null) return 'unknown';
  if (state === 'not found') return state;
  if (state.active === 'failed' || state.sub === 'failed') return 'failed';
  if (state.active === 'active' && state.sub === 'waiting') return 'waiting';
  if (state.active === 'inactive') return 'inactive';
  return `${state.active}/${state.sub}`;
}
// The timer's reported real-time elapse, never a computed cadence. A value that
// systemd still reports for a timer that is not waiting keeps that context.
function nextTrigger(unit: Unit | null, waiting: boolean) {
  if (unit?.nextTrigger == null) return 'unknown';
  return waiting ? unit.nextTrigger : `${unit.nextTrigger} (timer not waiting)`;
}
function UnitDetail({ unit, style }: { unit: Unit; style: { color: string } }) {
  return <View style={{ gap: 4 }}>
    <Text style={style}>{unit.id}</Text>
    <Text style={style}>Load: {unit.loadState ?? 'unavailable'}; Active: {unit.activeState ?? 'unavailable'}; Substate: {unit.subState ?? 'unavailable'}</Text>
    <Text style={style}>Unit file: {unit.unitFileState ?? 'unavailable'}; Service/timer result: {unit.result ?? 'unavailable'}</Text>
    <Text style={style}>Last trigger: {unit.lastTrigger ?? 'unavailable'}; Next trigger (realtime): {unit.nextTrigger ?? 'unavailable'}</Text>
    {unit.problems.map((problem, i) => <Text key={i} style={style}>{problem.source}: {problem.code}</Text>)}
  </View>;
}

const configLifetime = 5 * 60_000;
const primarySettings = ['dispatch_label', 'active_milestone', 'base_branch', 'max_concurrency'];
function settingText(value: SettingValue) {
  if (!Array.isArray(value)) return String(value ?? 'unset');
  return value.map(item => typeof item === 'string' ? item :
    `${item.source} (${item.enabled ? 'enabled' : 'disabled'})`).join(', ') || 'none';
}

// Rich deployment detail is selection/expansion evidence only. The Overview
// landing loads it for one deployment, never for every configured repository.
function DeploymentDetail({ entry, connected, foreground, ...props }: Props & {
  entry: Entry; connected: boolean; foreground: boolean;
}) {
  const read = useRpc(fleetRead);
  const readConfig = useRpc(deploymentsConfig);
  const manual = useRef(false);
  const config = useQuery({
    queryKey: ['paseo-orbi', props.host.id, entry.id, `deployments.config:${entry.repo}`],
    queryFn: () => readConfig({ deploymentId: entry.id, ...(manual.current && { manualRefresh: true }) }),
    enabled: connected && foreground,
    staleTime: configLifetime, gcTime: configLifetime, retry: false,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const configError = Problem.shape.code.safeParse(config.error?.message);
  const query = useObservationQuery<FleetSnapshot>({
    hostId: props.host.id, deploymentId: entry.id, selector: `fleet.read:${entry.repo}`, connected, foreground,
    read: () => read({ deploymentId: entry.id }),
  });
  const refresh = async () => {
    void query.refresh();
    manual.current = true;
    try { await config.refetch({ cancelRefetch: false }); }
    finally { manual.current = false; }
  };
  const text = { color: props.theme.colors.foreground };
  return <View testID={`orbi-deployment-${entry.id}`} style={{ gap: 8 }}>
    <ObservationView connected={connected} foreground={foreground} {...query}
      refresh={refresh} theme={props.theme}>{data => {
      const grouped = slots(data.units);
      return <View style={{ gap: 8 }}>
        <Text style={text}>Profile: {data.profile}</Text>
        <Text style={text}>Configured capacity: {data.configuredCapacity}; Occupancy: {data.status ? `${data.status.slots.filter(slot => slot.held).length} of ${data.status.capacity}` : 'unknown'}</Text>
        {data.status ? <View>
          {data.status.slots.map(slot => <Text key={slot.slot} style={text}>Slot {slot.slot} · {slot.held ? `Held${slot.issue ? ` for #${slot.issue}` : ''}${slot.repo ? ` · ${slot.repo}` : ''}` : 'Free'}</Text>)}
          <Text style={text}>Active deliveries: {data.status.active.length}</Text>
          {data.status.active.map(row => <Text key={row.number} style={text}>#{row.number} {row.title} · {row.state}</Text>)}
          <Text style={text}>Next ready: {data.status.ready ? `#${data.status.ready.number} ${data.status.ready.title}` : 'none'}</Text>
          <Text style={text}>Last result: {data.status.result ? `#${data.status.result.number} ${data.status.result.title} · ${data.status.result.url}` : 'none'}</Text>
        </View> : <Text style={text}>Status unavailable. Check orbi status --json, then Refresh.</Text>}
        {data.units.length > 0 && <Text style={text}>Worker and timer are separate units: a waiting timer does not guarantee that a worker starts or picks up an issue.</Text>}
        {grouped.ordered.map(({ key, slot, service, timer }) => {
          const timerFact = timerState(timer);
          return <View key={key} style={{ gap: 4 }}>
            <Text accessibilityRole="summary" style={text}>{`Slot ${slot} · Worker ${workerState(service)} · Timer ${timerFact} · Next trigger ${nextTrigger(timer, timerFact === 'waiting')}`}</Text>
            {service !== null && <UnitDetail unit={service} style={text} />}
            {timer !== null && <UnitDetail unit={timer} style={text} />}
          </View>;
        })}
        {grouped.unpaired.map(unit => <UnitDetail key={unit.id} unit={unit} style={text} />)}
      </View>;
    }}</ObservationView>
    <Text style={text}>Effective Orbi settings</Text>
    {config.isFetching && <Text style={text}>Reading settings…</Text>}
    {config.isError && <Text style={text}>Settings unavailable{configError.success && ` (${configError.data})`}. Ask the operator to check orbi config, then Refresh.</Text>}
    {config.data && <View style={{ gap: 4 }}>
      <Text style={text}>{!connected || config.isError || config.isStale ? 'Stale · ' : ''}Settings read: {formatLocalTime(new Date(config.dataUpdatedAt).toISOString())}</Text>
      <Text style={text}>Repository policy: {config.data.policy.state}{config.data.policy.sha && ` (${config.data.policy.sha})`}{config.data.policy.reason && ` — ${config.data.policy.reason}`}</Text>
      {[...new Set([...primarySettings, ...Object.keys(config.data.keys)])].map(key => {
        const setting = config.data.keys[key];
        if (!setting) return null;
        const label = key[0].toUpperCase() + key.slice(1).replaceAll('_', ' ');
        return <Text key={key} style={text}>{label}: {'value' in setting
          ? `${settingText(setting.value)} (${setting.source})`
          : `${settingText(setting.host)} (host), ${settingText(setting.repository)} (repository)`}</Text>;
      })}
    </View>}
    <WorkspaceShortcut hostId={props.host.id} deploymentId={entry.id} repo={entry.repo}
      connected={connected} foreground={foreground} theme={props.theme} />
    <Text style={text}>{'Unit reads unavailable? Ask the operator to check user-unit access, then Refresh. '}
      {entry.controls === null
        ? 'This view only reads. No service actions are granted for this repository.'
        : 'This view only reads. Granted Start, Stop and Restart are on Services → Details.'}</Text>
  </View>;
}

function DeploymentRow({ entry, openId, setOpenId, observedIds, connected, foreground, ...props }: Props & {
  entry: Entry; openId: string | null; setOpenId: (id: string | null) => void;
  observedIds: string[] | null; connected: boolean; foreground: boolean;
}) {
  const open = openId === entry.id;
  const text = { color: props.theme.colors.foreground };
  const observed = observedIds === null ? null : observedIds.includes(entry.id);
  return <View testID={`orbi-deployment-row-${entry.id}`} style={{ gap: 8, padding: props.layout.compact ? 12 : 16, borderWidth: 1, borderColor: props.theme.colors.foreground }}>
    <View style={{ flexDirection: props.layout.compact ? 'column' : 'row', flexWrap: 'wrap', gap: 8, alignItems: props.layout.compact ? 'flex-start' : 'center' }}>
      <Text style={text}>{entry.label} ({entry.repo})</Text>
      {observed !== null && <Text style={text}>{observed ? 'Observed in this host service check' : 'Not observed in this host service check'}</Text>}
    </View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <ActionButton label={open ? 'Hide details' : 'Show details'} accessibilityName={`${open ? 'Hide' : 'Show'} details for ${entry.label}`}
        expanded={open} selected={open} theme={props.theme} onPress={() => setOpenId(open ? null : entry.id)} />
      <ActionButton label="View active work in Issues" accessibilityName={`Active work for ${entry.label}`} theme={props.theme}
        onPress={() => props.openScreen({ screenId: 'issues', params: { deploymentId: entry.id } })} />
    </View>
    {open && <DeploymentDetail {...props} entry={entry} connected={connected} foreground={foreground} />}
  </View>;
}

// The Shell is the sole catalog/foreground/connectivity owner for every route.
export function Fleet({ entries, observedIds, connected, foreground, ...props }: Props & {
  entries: DeploymentCatalog['entries']; observedIds: string[] | null; connected: boolean; foreground: boolean;
}) {
  const text = { color: props.theme.colors.foreground };
  const available = entries.filter(entry => entry.status === 'available');
  const preferred = available.find(entry => entry.id === props.params.deploymentId)?.id ?? available[0]?.id ?? null;
  const [openId, setOpenId] = useState<string | null>(preferred);
  return <View testID="orbi-fleet" style={{ gap: 12 }}>
    <Text style={text}>Fleet — read-only</Text>
    <Text style={text}>Configured capacity is not live occupancy or a machine-wide capacity promise.</Text>
    <Text style={text}>One deployment detail loads for the selected or expanded row; other repositories are listed without a read.</Text>
    {available.map(entry => <DeploymentRow key={`${props.host.id}:${entry.id}:${entry.repo}`} {...props} entry={entry} connected={connected} foreground={foreground} openId={openId} setOpenId={setOpenId} observedIds={observedIds} />)}
  </View>;
}
