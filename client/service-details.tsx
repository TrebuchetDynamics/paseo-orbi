import { useEffect, useRef, useState } from 'react';
import type { PluginClientContext, PluginHostProps } from '@getpaseo/plugin/client';
import { useRpc } from '@getpaseo/plugin/client';
import { useQueryClient } from '@tanstack/react-query';
import { Text, View } from 'react-native';
import type { ControlAction, DeploymentCatalog } from '../shared/common';
import type { InventoryGroup, InventoryUnit } from '../shared/services';
import type { ControlObservation, ControlOutcome, ControlReason } from '../shared/service-control';
import { servicesControl } from '../shared/service-control';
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

// ---- Operator-authorized service controls -----------------------------------
// The client only ever names an approved deployment, an observed slot inside
// the catalog's approved bound, and an approved action. The exact unit and the
// lifecycle command are derived on the daemon; a display label is never
// authority and this screen cannot widen the operator grant.

const actionText: Record<ControlAction, string> = { start: 'Start', stop: 'Stop', restart: 'Restart' };
const effectText: Record<ControlAction, string> = {
  start: 'start this runner slot so its scheduler can pick up work',
  stop: 'stop this runner slot through its operator-bound Orbi lifecycle command',
  restart: 'restart this runner slot through its operator-bound Orbi lifecycle command; the plugin refuses it unless the slot was observed idle or failed, but only that command can refuse or drain a slot that is active when it runs',
};
const reasonText: Record<ControlReason, string> = {
  deployment_unavailable: 'Not approved: this repository is not in the current authorized configuration.',
  action_not_approved: 'Not approved: the operator has not granted this action for this repository.',
  target_out_of_range: "Not approved: this slot is outside the repository's approved targets.",
  active_delivery: 'Restart refused: this slot is running or starting. Use Stop then Start when it’s safe to interrupt work.',
  disposed: 'Not sent: the plugin is stopping or its operator grant was withdrawn.',
  busy: 'Another action for this repository is still in progress. Nothing else was sent.',
  process_failed: 'The lifecycle command failed. Check the slot state before trying again.',
  process_timeout: 'Outcome unknown: the lifecycle command did not finish in time and may still be running. Recheck the slot before trying again.',
  process_limit: 'Not sent: too many lifecycle commands are already running.',
  observe_failed: 'Outcome unknown: the slot state could not be re-read. Recheck the slot before trying again.',
};
function observedText(observed: ControlObservation | null): string {
  if (!observed) return 'state not re-observed';
  if (observed.activeState === 'failed' || observed.subState === 'failed') return 'Failed';
  if (observed.loadState === 'not-found') return 'Unit not found';
  if (observed.activeState === 'inactive' && observed.subState === 'dead') return 'Idle';
  if (observed.activeState === 'active' && observed.subState === 'running') return 'Running';
  return `${observed.activeState}/${observed.subState}`;
}
// Numeric instances this row actually observed, bounded by the operator-approved
// target range. An unobserved or out-of-range instance is never offered.
function controlSlots(group: InventoryGroup, bound: number): number[] {
  const slots = new Set<number>();
  for (const unit of group.units) {
    const match = /^(.+)@(\d+)\.(?:service|timer)$/.exec(unit.id);
    if (!match || match[1] !== group.label) continue;
    const slot = Number(match[2]);
    if (Number.isSafeInteger(slot) && slot >= 1 && slot <= bound) slots.add(slot);
  }
  return [...slots].sort((left, right) => left - right);
}
type ControlFeedback = Readonly<{
  action: ControlAction; slot: number; outcome: ControlOutcome; reason: ControlReason | null;
  observed: ControlObservation | null; transport: boolean;
}>;
function feedbackText(feedback: ControlFeedback): string {
  if (feedback.transport) return `${actionText[feedback.action]} outcome unknown · Slot ${feedback.slot} · the request did not complete. Nothing is reported as success; recheck the slot before trying again.`;
  if (feedback.outcome === 'pending') return reasonText.busy;
  // The daemon also refuses restart when it cannot confirm idle or failed.
  const observed = feedback.observed;
  if (feedback.reason === 'active_delivery' && observed && observed.activeState !== 'activating'
    && !(observed.activeState === 'active' && observed.subState === 'running')) {
    return `Restart refused · Slot ${feedback.slot} · ${observedText(observed)}. Recheck the slot before using Stop then Start.`;
  }
  if (feedback.outcome === 'denied') return feedback.reason === null ? 'Not sent.' : reasonText[feedback.reason];
  const state = observedText(feedback.observed);
  const reason = feedback.reason === null ? '' : ` ${reasonText[feedback.reason]}`;
  if (feedback.outcome === 'succeeded') return `${actionText[feedback.action]} succeeded · Slot ${feedback.slot} · ${state}`;
  if (feedback.outcome === 'failed') return `${actionText[feedback.action]} failed · Slot ${feedback.slot} · ${state}.${reason}`;
  return `${actionText[feedback.action]} outcome unknown · Slot ${feedback.slot} · ${state}.${reason} No automatic retry was made.`;
}

function FamilyActions({ hostId, hostLabel, entry, group, theme, stale }: {
  hostId: string; hostLabel: string; entry: DeploymentCatalog['entries'][number];
  group: InventoryGroup; theme: PluginHostProps['theme'];
  // Retained evidence: the slot facts may already be untrue, so this view offers
  // no new action until a current read succeeds again.
  stale: boolean;
}) {
  const text = { color: theme.colors.foreground };
  const secondary = { ...text, fontSize: 12 };
  const call = useRpc(servicesControl);
  const queryClient = useQueryClient();
  const controls = entry.controls;
  const slots = controls === null ? [] : controlSlots(group, controls.slots);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<{ action: ControlAction; slot: number } | null>(null);
  const [sending, setSending] = useState<{ action: ControlAction; slot: number } | null>(null);
  const [feedback, setFeedback] = useState<ControlFeedback | null>(null);
  // A host switch unmounts this row (it is keyed by host and family). This guard
  // only stops a late answer from publishing into a row that is already gone.
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  // Stale evidence closes the disclosure and drops an unsubmitted confirmation;
  // neither is restored when current evidence returns. A submit already on its
  // way keeps its own progress and result, so a real outcome is never lost.
  useEffect(() => { if (stale) { setOpen(false); setConfirming(null); } }, [stale]);
  if (controls === null) return null;
  // A confirmation is transient. It is only active while it still names a slot
  // the current inventory observes and an action the current grant approves, so
  // a poll that drops the instance (systemd unloads idle template instances) or a
  // narrowed grant can never leave every action disabled with no Cancel shown.
  const active = confirming !== null && slots.includes(confirming.slot) && controls.actions.includes(confirming.action)
    ? confirming : null;

  const submit = async (action: ControlAction, slot: number) => {
    if (sending !== null) return;
    setSending({ action, slot });
    try {
      const result = await call({ deploymentId: entry.id, slot, action });
      if (result.outcome === 'succeeded') {
        void queryClient.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'host', 'services.inventory'], exact: true });
      }
      if (!mounted.current) return;
      setFeedback({ action, slot, outcome: result.outcome, reason: result.reason, observed: result.observed, transport: false });
      setConfirming(null);
    } catch {
      // A failed transport is not evidence that nothing ran, so it is never
      // reported as success and never retried automatically.
      if (!mounted.current) return;
      setFeedback({ action, slot, outcome: 'unknown', reason: null, observed: null, transport: true });
      setConfirming(null);
    } finally { if (mounted.current) setSending(null); }
  };

  return <View testID={`orbi-actions-${group.label}`} style={{ gap: 8, maxWidth: '100%' }}>
    {stale
      ? <Text style={text}>Actions are hidden until services are read again.</Text>
      : <ActionButton label={open ? 'Hide actions' : 'Actions'} accessibilityName={`Actions for ${group.label}`}
        expanded={open} theme={theme} onPress={() => { if (open) setConfirming(null); setOpen(!open); }} />}
    {!stale && open && <View style={{ gap: 8 }}>
      {slots.length === 0 && <Text style={text}>No observed slot is inside this repository's approved targets.</Text>}
      {slots.map(slot => {
        const service = group.units.find(unit => unit.kind === 'service' && unit.id === `${group.label}@${slot}.service`);
        const pending = active !== null && active.slot === slot;
        return <View key={`${hostId}:${group.label}:${slot}`} style={{ gap: 4 }}>
          <Text style={text}>{`Slot ${slot} · ${slotState(service)}`}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {controls.actions.map(action => <ActionButton key={action} label={actionText[action]}
              accessibilityName={`${actionText[action]} slot ${slot}`}
              variant={action === 'start' ? 'primary' : action === 'stop' ? 'danger' : 'secondary'}
              disabled={sending !== null || active !== null}
              busy={sending !== null && pending && active?.action === action} theme={theme}
              onPress={() => { setFeedback(null); setConfirming({ action, slot }); }} />)}
          </View>
          {pending && active !== null && <View testID={`orbi-confirm-${group.label}-${slot}`} style={{ gap: 4 }}>
            <Text style={text}>{`Confirm ${actionText[active.action].toLowerCase()} · Slot ${slot}`}</Text>
            <Text style={text}>{`Host: ${hostLabel}`}</Text>
            <Text style={text}>{`Repository: ${entry.repo}`}</Text>
            <Text style={text}>{`Target: ${group.label}@${slot}.service`}</Text>
            <Text style={text}>{`Effect: ${effectText[active.action]}`}</Text>
            <Text style={secondary}>Confirmation is not authorization. The daemon rechecks the operator grant before it runs anything.</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <ActionButton label={sending !== null ? 'Submitting…' : `Confirm ${actionText[active.action].toLowerCase()}`}
                accessibilityName={`Confirm ${actionText[active.action].toLowerCase()} slot ${slot}`}
                variant={active.action === 'stop' ? 'danger' : 'primary'} disabled={sending !== null} busy={sending !== null} theme={theme}
                onPress={() => void submit(active.action, slot)} />
              <ActionButton label="Cancel" accessibilityName={`Cancel ${actionText[active.action].toLowerCase()} slot ${slot}`}
                disabled={sending !== null} theme={theme} onPress={() => setConfirming(null)} />
            </View>
          </View>}
        </View>;
      })}
      {feedback !== null && <Text accessibilityRole="alert" testID={`orbi-control-result-${group.label}`} style={text}>{feedbackText(feedback)}</Text>}
    </View>}
    {stale && <View style={{ gap: 8 }}>
      {sending !== null && <Text style={text}>{`Submitting ${actionText[sending.action].toLowerCase()} · Slot ${sending.slot}…`}</Text>}
      {feedback !== null && <Text accessibilityRole="alert" testID={`orbi-control-result-${group.label}`} style={text}>{feedbackText(feedback)}</Text>}
    </View>}
  </View>;
}

// Host-scoped detail view. A selected label is only a selection: every fact is
// resolved again from the selected host's current inventory evidence, so a
// passed or stale unit/path can never become authority for what is shown. The
// service name, health summary and freshness lead; setup material and
// the raw unit records never occupy the default view.
export function ServiceDetails({ hostId, hostLabel, group, name, theme, entries, openScreen, onBack, lastSeen, catalogEvidence }: {
  hostId: string; hostLabel: string; theme: PluginHostProps['theme'];
  group: InventoryGroup | null; name: string | null;
  entries: DeploymentCatalog['entries'] | null;
  openScreen: PluginClientContext['openScreen'];
  onBack: () => void;
  // Retained evidence keeps its last successful time here too, so the facts on
  // this view never read as a current observation.
  lastSeen: string | null;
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
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {count > 0 && <ActionButton label={label} accessibilityName={label} expanded={expanded} theme={theme} onPress={() => setExpanded(!expanded)} />}
      {entry && <FamilyActions hostId={hostId} hostLabel={hostLabel} entry={entry} group={group} theme={theme} stale={lastSeen !== null} />}
    </View>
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
