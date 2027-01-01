import { useEffect, useState } from 'react';
import type { PluginClientContext, PluginHostProps, PluginScreenProps } from '@getpaseo/plugin/client';
import { useRpc } from '@getpaseo/plugin/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Text, View } from 'react-native';
import type { DeploymentCatalog } from '../shared/common';
import type { InventoryGroup, InventoryUnit } from '../shared/services';
import { deploymentsCandidates, deploymentsMilestones, deploymentsAct, jobsList, type Request } from '../shared/jobs';
import { creation, confirmation, jobText, missingHelper, refusedCopy } from '../shared/copy';
import { deploymentsConfig, fleetRead, type FleetSnapshot } from '../shared/fleet';
import { useObservationQuery } from './observation';
import { LabeledInput, Disclosure, ProblemDiagnostics, relativeTime, Sheet } from './ui';
import { instancesOf, isFailed, isScheduled, isTemplate, isWorking, serviceState } from '../shared/service-state';
import { compareSlots, serviceHealth, slotOf, slotState, stoppedText } from './copy';
import { ActionButton } from './action-button';
import { associationOf, authorizedEntry, type CatalogEvidence } from './repository-catalog';
import type { Work } from '../shared/board';
import { useBoard, useWork } from './board';
import { NeedsYouRows } from './needs-you';
import { RecentSessions, SessionButton } from './session-sheet';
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

// systemctl prints UTC timestamps with a weekday, which native Date.parse need not accept.
const triggerTime = (value?: string | null) => value?.replace(/^\w{3} (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.\d+)? UTC$/, '$1T$2Z') ?? '';

function deploymentStatus(group: InventoryGroup, complete: boolean, work: Work['work'], fleet?: FleetSnapshot): { stop: boolean; line: string; issue?: number | null } {
  const instances = instancesOf(group);
  const workers = instances.filter(isWorking);
  const timers = instances.filter(isScheduled);
  const { state, interrupted } = serviceState(group, complete);
  // Which control is offered keeps its own rule: a starting or finishing worker alone does not offer Stop.
  const status = { stop: timers.length > 0 || workers.some(({ runtime }) => runtime?.activeState === 'active' && runtime.subState === 'running') };
  if (state === 'running') {
    const current = work.find(row => row.deploymentId === group.deploymentId && row.issue &&
      workers.some(worker => slotOf(group, worker) === String(row.slot)))?.issue;
    if (current) return { ...status, issue: current.number, line: `Running · #${current.number} ${current.title}` };
    const issue = fleet?.status?.slots.find(slot => slot.held && slot.issue && slot.repo === fleet.repo &&
      workers.some(worker => slotOf(group, worker) === String(slot.slot)))?.issue;
    return { ...status, issue, line: issue ? `Running · #${issue}` : 'Running' };
  }
  if (state === 'failed') {
    const failed = instances.find(isFailed);
    const timerId = failed?.id.replace(/\.service$/, '.timer');
    const last = fleet?.units.find(unit => unit.id === timerId)?.lastTrigger;
    const age = failed?.kind === 'service' && relativeTime(triggerTime(last));
    return { ...status, line: age ? `Failed · last run failed ${age}` : 'Failed' };
  }
  if (state === 'idle') {
    const now = Date.now();
    const next = Math.min(...(fleet?.units ?? []).filter(unit => timers.some(timer => timer.id === unit.id))
      .map(unit => Date.parse(triggerTime(unit.nextTrigger))).filter(time => time > now));
    return { ...status, line: Number.isFinite(next) ? `Idle · next check in ${Math.ceil((next - now) / 60000)} min` : 'Idle' };
  }
  return { ...status, line: state === 'stopped' ? stoppedText(interrupted) : 'Unknown' };
}

function SettingChoices({ hostId, deploymentId, action, theme, submit, cancel }: {
  hostId: string; deploymentId: string; action: 'model' | 'milestone'; theme: PluginHostProps['theme'];
  submit: (input: Request) => void; cancel: () => void;
}) {
  const candidates = useRpc(deploymentsCandidates);
  const milestones = useRpc(deploymentsMilestones);
  const [allowMetered, setMetered] = useState(false);
  const choices = useQuery({ queryKey: ['paseo-orbi', hostId, deploymentId, 'choices', action], retry: false,
    queryFn: async () => action === 'model'
      ? (await candidates({ modelsOnly: true })).models.map(m => ({ key: m.key, label: `${m.provider}/${m.model}` }))
      : (await milestones({ deploymentId })).map(title => ({ key: title, label: title })) });
  const message = choices.isFetching ? 'Loading choices…' : choices.isError ? 'Could not load choices. Close and try again.'
    : !choices.data?.length ? action === 'model' ? creation.none : 'No open milestones.' : null;
  return <View style={{ gap: 8 }}>
    {action === 'model' && <ActionButton theme={theme} label={allowMetered ? `✓ ${creation.paid}` : creation.paid}
      accessibilityName={creation.paid} selected={allowMetered} onPress={() => setMetered(!allowMetered)} />}
    {message ? <Text style={{ color: theme.colors.foreground }}>{message}</Text> : choices.data?.map(({ key, label }) =>
      <ActionButton key={key} theme={theme} label={label} accessibilityName={label} onPress={() => submit(action === 'model'
        ? { deploymentId, action, modelKey: key, allowMetered } : { deploymentId, action, title: label })} />)}
    <ActionButton theme={theme} label="Cancel" accessibilityName="Cancel" onPress={cancel} />
  </View>;
}

type Navigation = { navigation?: PluginScreenProps['navigation']; openScreen: PluginClientContext['openScreen'] };

function FamilyActions({ navigation, openScreen, started, model, milestone, hostId, hostLabel, entry, capacity, stop, status, theme, stale, reachable }: Navigation & {
  started: (id: string) => void;
  hostId: string; hostLabel: string; entry: DeploymentCatalog['entries'][number];
  model: string; milestone: string; capacity: number; stop: boolean; status: string; theme: PluginHostProps['theme']; stale: boolean; reachable: boolean;
}) {
  const deploymentId = entry.id;
  const call = useRpc(deploymentsAct);
  const list = useRpc(jobsList);
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<keyof typeof confirmation | null>(null);
  const [choice, setChoice] = useState<'model' | 'milestone' | 'remove' | null>(null);
  const [more, setMore] = useState(false);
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
  const busy = sending || running || !data || isError || !reachable;
  const disabled = unavailable || busy;
  useEffect(() => {
    if (stale || busy) { setChoice(null); setMore(false); }
    if (stale || disabled) setConfirm(null);
  }, [stale, disabled, busy]);
  useEffect(() => {
    if (!job?.endedAt || stale) return;
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'catalog', 'deployments.list'] });
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'host'] });
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, deploymentId, 'deployments.config'] });
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, deploymentId, 'fleet.read'] });
  }, [job?.id, job?.endedAt, stale, hostId, deploymentId, client]);

  async function submit(input: Request) {
    if (busy || (unavailable && input.action !== 'milestone' && input.action !== 'notify')) return;
    setChoice(null);
    setSending(true);
    setConfirm(null);
    setNotice(null);
    try {
      const result = await call(input);
      if ('jobId' in result) setSubmitted({ id: result.jobId, slots: input.action === 'slots' ? input.slots : undefined });
      else if (result.refused === 'helper_missing') {
        setMissing(true);
        void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'catalog', 'deployments.list'] });
      } else if (result.refused === 'model_unavailable') setNotice('Model unavailable. Reopen Model to refresh the choices.');
      else setNotice(refusedCopy[result.refused]);
    } catch { setNotice('Request outcome unknown. Check services before trying again.'); }
    await refetch();
    setSending(false);
  }
  const text = { color: theme.colors.foreground };
  const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const;
  const confirmLabel = confirm === 'slots' ? 'Apply' : `Confirm ${confirm}`;
  const progress = job ? jobText(job, submitted?.id === job.id ? submitted.slots : undefined, dataUpdatedAt) : null;
  return <View style={{ gap: 8 }}>
    {isError ? <Text style={text}>Couldn't check job progress. Retrying…</Text>
      : sending ? <Text style={text}>Submitting…</Text> : progress && progress !== status && <Text style={text}>{progress}</Text>}
    {!stale && choice === 'remove' && !disabled && <RemoveDeployment key={entry.repo} entry={entry} hostLabel={hostLabel} theme={theme}
      started={started} cancel={() => setChoice(null)} />}
    {!stale && choice && choice !== 'remove' && !busy && <SettingChoices hostId={hostId} deploymentId={deploymentId} theme={theme}
      action={choice} submit={submit} cancel={() => setChoice(null)} />}
    {!stale && !confirm && !choice && <View style={row}>
      {stop ? <ActionButton label="Stop" accessibilityName="Stop" variant="primary" theme={theme} disabled={disabled} onPress={() => setConfirm('stop')} />
        : <ActionButton label="Start" accessibilityName="Start" variant="primary" theme={theme} disabled={disabled}
          onPress={() => void submit({ deploymentId, action: 'start' })} />}
      <SessionButton navigation={navigation} hostId={hostId} hostLabel={hostLabel} deploymentId={deploymentId} deploymentLabel={entry.label} theme={theme} />
      <ActionButton label="More" accessibilityName="More" theme={theme} disabled={busy} onPress={() => setMore(true)} />
    </View>}
    <Sheet theme={theme} title="More" open={more && !stale && !busy} onOpenChange={setMore} items={[
      { id: 'issues', title: 'Issues', onPress: () => openScreen({ screenId: 'issues', params: { deploymentId } }) },
      { id: 'update', title: 'Update', disabled, onPress: () => setConfirm('update') },
      { id: 'slots', title: `Slots: ${capacity}`, disabled, onPress: () => { setSlots(capacity); setConfirm('slots'); } },
      { id: 'milestone', title: milestone, onPress: () => setChoice('milestone') },
      { id: 'health', title: 'Check health', disabled, onPress: () => void submit({ deploymentId, action: 'health' }) },
      { id: 'notify', title: 'Send test message', onPress: () => void submit({ deploymentId, action: 'notify' }) },
      { id: 'remove', title: 'Remove deployment', disabled, onPress: () => setChoice('remove') },
    ]} />
    {!stale && !confirm && !choice && <ActionButton theme={theme} label={model} accessibilityName={model} disabled={disabled} onPress={() => setChoice('model')} />}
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
  </View>;
}

function RemoveDeployment({ entry, hostLabel, theme, started, cancel }: {
  cancel: () => void;
  entry: DeploymentCatalog['entries'][number]; hostLabel: string; theme: PluginHostProps['theme']; started: (id: string) => void;
}) {
  const call = useRpc(deploymentsAct);
  const [typed, setTyped] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const name = entry.repo.split('/')[1];
  async function submit() {
    if (typed !== name || sending) return;
    setSending(true);
    setError('');
    try {
      const result = await call({ deploymentId: entry.id, action: 'remove' });
      if ('jobId' in result) started(result.jobId);
      else setError(result.refused === 'helper_missing' ? missingHelper(hostLabel) : refusedCopy[result.refused]);
    } catch { setError(creation.unknown); }
    setSending(false);
    setTyped('');
  }
  return <View style={{ gap: 8 }}>
    <Text style={{ color: theme.colors.foreground }}>{`This stops Orbi for ${entry.repo} and archives its setup on ${hostLabel}. Your checkout and GitHub issues stay.`}</Text>
    <LabeledInput theme={theme} label={`Type ${name} to confirm`} autoCapitalize="none" autoCorrect={false} value={typed} onChangeText={setTyped} editable={!sending} />
    <ActionButton theme={theme} label="Remove" accessibilityName="Remove" variant="danger" disabled={typed !== name} busy={sending} onPress={() => void submit()} />
    <ActionButton theme={theme} label="Cancel" accessibilityName="Cancel" disabled={sending} onPress={cancel} />
    {error && <Text accessibilityRole="alert" style={{ color: theme.colors.foreground }}>{error}</Text>}
  </View>;
}

// Host-scoped detail view. A selected label is only a selection: every fact is
// resolved again from the selected host's current inventory evidence, so a
// passed or stale unit/path can never become authority for what is shown. The
// service name, health summary and freshness lead; setup material and
// the raw unit records never occupy the default view.
export function ServiceDetails({ hostId, hostLabel, group, complete, name, theme, entries, openScreen, navigation, lastSeen, catalogEvidence, reachable }: Navigation & {
  hostId: string; hostLabel: string; theme: PluginHostProps['theme'];
  group: InventoryGroup | null; complete: boolean; name: string | null;
  entries: DeploymentCatalog['entries'] | null;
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
  const readFleet = useRpc(fleetRead);
  const readConfig = useRpc(deploymentsConfig);
  const deploymentId = entry?.id ?? '';
  const enabled = !!entry && reachable && lastSeen === null;
  const reach = { connected: enabled, foreground: reachable };
  const board = useBoard(hostId, reach);
  const work = useWork(hostId, reach);
  const { observation } = useObservationQuery<FleetSnapshot>({ hostId, deploymentId, selector: 'fleet.read',
    connected: enabled, foreground: reachable, read: () => readFleet({ deploymentId }) });
  const config = useQuery({ queryKey: ['paseo-orbi', hostId, deploymentId, 'deployments.config'], enabled, retry: false,
    queryFn: () => readConfig({ deploymentId }) });
  // The family can vanish from inventory before the final job poll.
  const [removing, setRemoving] = useState<string>();
  const list = useRpc(jobsList);
  const client = useQueryClient();
  const removal = useQuery({ queryKey: ['paseo-orbi', hostId, 'remove', removing], enabled: !!removing && reachable, retry: false,
    queryFn: async () => (await list({})).find(job => job.id === removing && job.action === 'remove') ?? null,
    refetchInterval: ({ state }) => state.error || state.data?.state === 'running' ? 5000 : false });
  const result = removal.data;
  useEffect(() => {
    if (!result?.endedAt) return;
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'catalog', 'deployments.list'] });
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'host'] });
    if (result.state === 'succeeded') openScreen({ screenId: 'services', params: { removed: result.id } });
  }, [result, client, hostId, openScreen]);
  if (removing) return <View style={{ gap: 8 }}>
    <Text style={text}>{result ? jobText(result) : removal.isError ? "Couldn't check job progress. Retrying…" : removal.isSuccess ? creation.unknown : 'Removing…'}</Text>
    {(result?.state === 'failed' || result === null) && <ActionButton theme={theme} label="Back" accessibilityName="Back" onPress={() => setRemoving(undefined)} />}
  </View>;
  if (!group || !name) return <View testID="orbi-service-details" style={{ gap: 8 }}>
    <Text testID="orbi-service-details-missing" style={text}>This service is not in the current host evidence. Refresh services to re-read this host; no other host or passed unit is used.</Text>
  </View>;
  const association = associationOf(group, entry, catalogEvidence);
  const { numbered, templates, other } = groupUnits(group);
  const count = numbered.length;
  const fleet = observation?.state === 'available' || observation?.state === 'partial' ? observation.data : null;
  const rows = enabled && !work.claim.stale ? work.observation?.data?.work : undefined;
  const { line, issue, stop } = deploymentStatus(group, complete, rows ?? [], fleet && fleet.repo === entry?.repo ? fleet : undefined);
  const concurrency = config.data?.keys.max_concurrency;
  const configured = concurrency && 'value' in concurrency ? concurrency.value : null;
  const capacity = typeof configured === 'number' && Number.isInteger(configured) && configured >= 1 && configured <= 5
    ? configured : entry?.capacity;
  const setting = (key: string) => {
    const field = config.data?.keys[key];
    return field && 'value' in field && typeof field.value === 'string' ? field.value : config.isLoading ? 'Loading…' : 'Unavailable';
  };
  const provider = config.data?.keys.pi_provider;
  const configuredModel = !board.claim.stale && board.observation?.data?.services.find(service =>
    service.group === group.label && service.deploymentId === deploymentId)?.model;
  const model = configuredModel ? [`${configuredModel.provider}/${configuredModel.model}`, configuredModel.thinking].filter(Boolean).join(' · ')
    : provider && 'value' in provider && provider.value ? `${provider.value}/${setting('pi_model')}` : setting('pi_model');
  const active = config.data?.keys.active_milestone;
  const milestone = active && 'value' in active && !active.value ? 'None' : setting('active_milestone');
  const raw = (unit: InventoryUnit) => <Text selectable key={unit.id} style={secondary}>{unitLine(unit)}</Text>;
  return <View testID="orbi-service-details" style={{ gap: 12, paddingBottom: 48 }}>
    <View>
      <Text accessibilityRole="header" testID="orbi-service-details-heading" style={{ ...text, fontSize: 20, fontWeight: '600' }}>{entry?.label ?? name}</Text>
      {entry && <Text testID="orbi-service-association" style={{ color: theme.colors.foregroundMuted }}>{entry.repo}</Text>}
    </View>
    {entry && issue ? <ActionButton theme={theme} variant="quiet" accessibilityName={line} style={{ paddingHorizontal: 0 }}
      onPress={() => openScreen({ screenId: 'issues', params: { deploymentId, issue: String(issue) } })}>
      <Text testID="orbi-service-status" style={{ color: theme.colors.accent }}>{line}</Text>
    </ActionButton> : <Text testID="orbi-service-status" style={text}>{entry ? line : serviceHealth(group, complete).summary}</Text>}
    {!entry && !expanded && numbered.map(([id, { service, timer }]) => {
      const exceptions = [];
      if (!service?.runtime || isFailed(service)) exceptions.push(slotState(service));
      if (!timer?.runtime || isFailed(timer)) exceptions.push(slotState(timer, true));
      return exceptions.length ? <Text key={id} style={text}>{`Slot ${id} · ${exceptions.join(' · ')}`}</Text> : null;
    })}
    {lastSeen !== null && <Text testID="orbi-service-details-last-seen" style={text}>{`Last seen ${formatLocalTime(lastSeen)}. Current activity unknown.`}</Text>}
    {entry ? <>
      <FamilyActions key={`${hostId}:${entry.id}:${entry.helperInstalled}`} hostId={hostId} hostLabel={hostLabel}
        navigation={navigation} openScreen={openScreen} started={setRemoving}
        model={`Model: ${model}`} milestone={`Milestone: ${milestone}`}
        entry={entry} capacity={capacity ?? 1} stop={stop} status={line} theme={theme} stale={lastSeen !== null} reachable={reachable} />
      {enabled && <NeedsYouRows board={board} key={deploymentId} hostId={hostId} deploymentId={deploymentId} theme={theme} openScreen={openScreen} {...reach} />}
      {enabled && navigation && <RecentSessions key={`sessions:${deploymentId}`} navigation={navigation} hostId={hostId} hostLabel={hostLabel}
        deploymentId={deploymentId} deploymentLabel={entry.label} theme={theme} />}
    </> : <Text testID="orbi-service-association" style={text}>{association.note}</Text>}
    {count > 0 && <ActionButton theme={theme} variant="quiet" label={`Slots (${count})`} accessibilityName={`Slots (${count})`}
      expanded={expanded} onPress={() => setExpanded(!expanded)} />}
    {expanded && numbered.map(([id, { service, timer }]) =>
      <Text key={id} style={text}>{`Slot ${id} · ${slotState(service)} · ${slotState(timer, true)}`}</Text>)}
    <Disclosure theme={theme} quiet label="Diagnostics">
      <View accessibilityLabel="Service diagnostics" testID="orbi-service-diagnostics" style={{ gap: 8 }}>
        {entry && [['Capacity', capacity ?? 'Unavailable'], ['Dispatch label', setting('dispatch_label')]].map(([label, value]) =>
          <View key={label} style={{ flexDirection: 'row', gap: 12, justifyContent: 'space-between' }}>
            <Text style={{ color: theme.colors.foregroundMuted }}>{label}</Text>
            <Text style={{ ...text, flexShrink: 1 }}>{value}</Text>
          </View>)}
        {count > 0 && <Text testID="orbi-service-slot-explanation" style={text}>{slotExplanation}</Text>}
        <ProblemDiagnostics theme={theme} problems={observation?.problems} rawOnly />
        {config.isError && <Text style={secondary}>Couldn't read deployment configuration.</Text>}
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
