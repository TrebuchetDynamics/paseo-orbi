import { useEffect, useState } from 'react';
import type { PluginClientContext, PluginHostProps } from '@getpaseo/plugin/client';
import { useRpc } from '@getpaseo/plugin/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Text, View } from 'react-native';
import type { DeploymentCatalog } from '../shared/common';
import type { InventoryGroup, InventoryUnit } from '../shared/services';
import { deploymentsAct, jobsList, type Request } from '../shared/jobs';
import { confirmation, jobText, missingHelper, refusedCopy } from '../shared/copy';
import { Disclosure } from './ui';
import { compareSlots, isFailed, isTemplate, serviceHealth, slotOf, slotState } from './copy';
import { ActionButton } from './action-button';
import { associationOf, authorizedEntry, type CatalogEvidence } from './repository-catalog';
import { formatLocalTime } from './time';

const unitLine = (unit: InventoryUnit) => {
  const runtime = unit.runtime === null ? 'runtime not observed' : `${unit.runtime.activeState}/${unit.runtime.subState}, load ${unit.runtime.loadState}`;
  const template = isTemplate(unit) ? ' (template, not a running service)' : '';
  return `${unit.id}: ${runtime}; unit file ${unit.unitFileState ?? 'not observed'}${template}`;
};
// One explanation for the whole list, not once per slot: the two subjects are
// parts of one slot, so neither an idle worker nor a waiting timer is a second
// service and a waiting timer does not establish that an issue is queued.
const slotExplanation = 'The timer schedules a check. The worker runs it. They are two parts of the same slot, not two workers.';

function groupUnits(group: InventoryGroup) {
  const slots = new Map<string, { service?: InventoryUnit; timer?: InventoryUnit }>();
  const templates: InventoryUnit[] = [], other: InventoryUnit[] = [];
  for (const unit of group.units) {
    const id = slotOf(group, unit);
    if (id === null) {
      (isTemplate(unit) ? templates : other).push(unit);
      continue;
    }
    const slot = slots.get(id) ?? {};
    slot[unit.kind] = unit;
    slots.set(id, slot);
  }
  const numbered = [...slots].sort(([a], [b]) => compareSlots(a, b));
  return { numbered, templates, other };
}

function FamilyActions({ hostId, hostLabel, entry, group, theme, stale, reachable }: {
  hostId: string; hostLabel: string; entry: DeploymentCatalog['entries'][number];
  group: InventoryGroup; theme: PluginHostProps['theme']; stale: boolean; reachable: boolean;
}) {
  const deploymentId = entry.id;
  const call = useRpc(deploymentsAct);
  const list = useRpc(jobsList);
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<keyof typeof confirmation | null>(null);
  const [slots, setSlots] = useState(1);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [submitted, setSubmitted] = useState<{ id: string; slots?: number } | null>(null);
  const { data, refetch, isError, dataUpdatedAt } = useQuery({
    queryKey: ['paseo-orbi', hostId, deploymentId, 'jobs.list'],
    queryFn: async () => (await list({ deploymentId })).filter(job => job.action !== 'ticket'), enabled: reachable, retry: false,
    refetchInterval: ({ state }) => state.error || state.data?.[0]?.state === 'running' ? 5000 : false,
  });
  const job = data?.[0];
  const running = job?.state === 'running';
  const unavailable = missing || !entry.helperInstalled;
  const disabled = unavailable || sending || running || !data || isError;
  useEffect(() => {
    if (stale || disabled) setConfirm(null);
  }, [stale, disabled]);
  useEffect(() => {
    if (!job?.endedAt || stale) return;
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'catalog', 'deployments.list'] });
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'host', 'services.inventory'] });
  }, [job?.endedAt, stale, hostId, client]);

  async function submit(input: Request) {
    if (disabled) return;
    setSending(true);
    setConfirm(null);
    setNotice(null);
    try {
      const result = await call(input);
      if ('jobId' in result) setSubmitted({ id: result.jobId, slots: input.action === 'slots' ? input.slots : undefined });
      else if (result.refused === 'helper_missing') {
        setMissing(true);
        void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'catalog', 'deployments.list'] });
      } else setNotice(refusedCopy[result.refused]);
    } catch { setNotice('Request outcome unknown. Check services before trying again.'); }
    await refetch();
    setSending(false);
  }
  const active = group.units.filter(unit => !unit.auxiliary && unit.runtime?.activeState === 'active');
  const timer = active.some(unit => unit.kind === 'timer');
  const text = { color: theme.colors.foreground };
  const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const;
  const confirmLabel = confirm === 'slots' ? 'Apply' : `Confirm ${confirm}`;
  const progress = job ? jobText(job, submitted?.id === job.id ? submitted.slots : undefined, dataUpdatedAt) : null;
  return <View style={{ gap: 8 }}>
    {!stale && <View style={row}>
      {!timer && <ActionButton label="Start" accessibilityName="Start" variant="primary" theme={theme} disabled={disabled || !!confirm}
        onPress={() => void submit({ deploymentId, action: 'start' })} />}
      {active.length > 0 && <ActionButton label="Stop" accessibilityName="Stop" variant="danger" theme={theme} disabled={disabled || !!confirm} onPress={() => setConfirm('stop')} />}
      <ActionButton label="Update" accessibilityName="Update" theme={theme} disabled={disabled || !!confirm} onPress={() => setConfirm('update')} />
      <ActionButton label={`Slots: ${entry.capacity}`} accessibilityName={`Slots: ${entry.capacity}`} theme={theme} disabled={disabled || !!confirm}
        onPress={() => { setSlots(entry.capacity ?? 1); setConfirm('slots'); }} />
    </View>}
    {!stale && confirm && !disabled && <>
      <Text style={text}>{confirmation[confirm]}</Text>
      <View style={row}>
        {confirm === 'slots' && <>
          <ActionButton label="−" accessibilityName="Decrease slots" theme={theme} disabled={slots <= 1} onPress={() => setSlots(slots - 1)} />
          <Text style={{ ...text, alignSelf: 'center' }}>{slots}</Text>
          <ActionButton label="+" accessibilityName="Increase slots" theme={theme} disabled={slots >= 5} onPress={() => setSlots(slots + 1)} />
        </>}
        <ActionButton label={confirmLabel} accessibilityName={confirmLabel}
          theme={theme} variant={confirm === 'stop' ? 'danger' : 'primary'} onPress={() => void submit(confirm === 'slots'
            ? { deploymentId, action: confirm, slots } : { deploymentId, action: confirm })} />
        <ActionButton label="Cancel" accessibilityName="Cancel" theme={theme} onPress={() => setConfirm(null)} />
      </View>
    </>}
    {unavailable && <Text style={text}>{missingHelper(hostLabel)}</Text>}
    {notice && <Text accessibilityRole="alert" style={text}>{notice}</Text>}
    {isError ? <Text style={text}>Couldn't check job progress. Retrying…</Text>
      : sending ? <Text style={text}>Submitting…</Text> : progress && <Text style={text}>{progress}</Text>}
  </View>;
}

// Host-scoped detail view. A selected label is only a selection: every fact is
// resolved again from the selected host's current inventory evidence, so a
// passed or stale unit/path can never become authority for what is shown. The
// service name, health summary and freshness lead; setup material and
// the raw unit records never occupy the default view.
export function ServiceDetails({ hostId, hostLabel, group, name, theme, entries, openScreen, onBack, lastSeen, catalogEvidence, reachable }: {
  hostId: string; hostLabel: string; theme: PluginHostProps['theme'];
  group: InventoryGroup | null; name: string | null;
  entries: DeploymentCatalog['entries'] | null;
  openScreen: PluginClientContext['openScreen'];
  onBack: () => void;
  // Retained evidence keeps its last successful time here too, so the facts on
  // this view never read as a current observation.
  lastSeen: string | null; reachable: boolean;
  // The shell's explicit catalog evidence: only a settled read can confirm or rule
  // out a link, so a pending read is never reported as a failure or an absence.
  catalogEvidence: CatalogEvidence;
}) {
  const text = { color: theme.colors.foreground };
  const secondary = { ...text, fontSize: 12 };
  const entry = group === null ? null : authorizedEntry(group, entries);
  const [expanded, setExpanded] = useState(false);
  const back = <ActionButton label="Back to Services" accessibilityName="Back to Services" theme={theme} onPress={onBack} />;
  if (!group || !name) return <View testID="orbi-service-details" style={{ gap: 8 }}>
    {back}
    <Text testID="orbi-service-details-missing" style={text}>This service is not in the current host evidence. Refresh services to re-read this host; no other host or passed unit is used.</Text>
  </View>;
  const association = associationOf(group, entry, catalogEvidence);
  const { numbered, templates, other } = groupUnits(group);
  const count = numbered.length;
  const label = expanded ? 'Hide slots' : `View ${count} slot${count === 1 ? '' : 's'}`;
  const raw = (unit: InventoryUnit) => <Text selectable key={unit.id} style={secondary}>{unitLine(unit)}</Text>;
  return <View testID="orbi-service-details" style={{ gap: 12, paddingBottom: 48 }}>
    {back}
    <Text accessibilityRole="header" testID="orbi-service-details-heading" style={{ ...text, fontSize: 20, fontWeight: '600' }}>{name}</Text>
    <Text testID="orbi-service-status" style={text}>{serviceHealth(group).summary}</Text>
    {!expanded && numbered.map(([id, { service, timer }]) => {
      const exceptions = [];
      if (!service?.runtime || isFailed(service)) exceptions.push(slotState(service));
      if (!timer?.runtime || isFailed(timer)) exceptions.push(slotState(timer, true));
      return exceptions.length ? <Text key={id} style={text}>{`Slot ${id} · ${exceptions.join(' · ')}`}</Text> : null;
    })}
    {lastSeen !== null && <Text testID="orbi-service-details-last-seen" style={text}>{`Last seen ${formatLocalTime(lastSeen)}. Current activity unknown.`}</Text>}
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
      <Text testID="orbi-service-association" style={{ ...text, flexShrink: 1 }}>{association.note}</Text>
      {entry && <ActionButton label="View" accessibilityName={`View repository ${entry.label}`} theme={theme}
        onPress={() => openScreen({ screenId: 'issues', params: { deploymentId: entry.id } })} />}
    </View>
    {entry && <FamilyActions key={`${hostId}:${entry.id}:${entry.helperInstalled}`} hostId={hostId} hostLabel={hostLabel}
      entry={entry} group={group} theme={theme} stale={lastSeen !== null} reachable={reachable} />}
    {count > 0 && <ActionButton label={label} accessibilityName={label} expanded={expanded} theme={theme} onPress={() => setExpanded(!expanded)} />}
    {expanded && numbered.map(([id, { service, timer }]) =>
      <Text key={id} style={text}>{`Slot ${id} · ${slotState(service)} · ${slotState(timer, true)}`}</Text>)}
    <Disclosure theme={theme} label="diagnostics">
      <View accessibilityLabel="Service diagnostics" testID="orbi-service-diagnostics" style={{ gap: 8 }}>
        {count > 0 && <Text testID="orbi-service-slot-explanation" style={text}>{slotExplanation}</Text>}
        <Text style={text}>{association.detail}</Text>
        <View testID="orbi-service-units" style={{ gap: 8 }}>
          {numbered.map(([id, { service, timer }]) => <View key={id} style={{ gap: 2 }}>
            <Text style={text}>{`Slot ${id}`}</Text>
            {service && raw(service)}{timer && raw(timer)}
          </View>)}
          {other.map(raw)}
          {templates.length > 0 && <View style={{ gap: 2 }}>
            <Text style={text}>Templates</Text>
            {templates.map(raw)}
          </View>}
        </View>
      </View>
    </Disclosure>
  </View>;
}
