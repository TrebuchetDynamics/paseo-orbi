import { useQuery, useQueryClient } from '@tanstack/react-query';
import { githubAccount, type GithubAccount } from '../shared/github-account';
import { NewDeployment } from './new-deployment';
import { deploymentsAct, jobsList, type Job } from '../shared/jobs';
import { jobText, updateRowText, missingHelper, refusedCopy, creation, githubAccountText, githubBudgetText, refreshGithubText } from '../shared/copy';
import { useEffect, useState, useRef, type ReactNode } from 'react';
import type { PluginClientContext, PluginHostProps } from '@getpaseo/plugin/client';
import { useRpc } from '@getpaseo/plugin/client';
import { Text, View } from 'react-native';
import type { DeploymentCatalog, Observation } from '../shared/common';
import { servicesInventory, type InventoryGroup, type ServiceInventory } from '../shared/services';
import { ServiceDetails } from './service-details';
import { ProblemDiagnostics, Section, StatusBadge } from './ui';
import { runtimeComplete } from '../shared/service-state';
import { serviceHealth } from './copy';
import { claimOf, readingEvidence, statusWord, useObservationQuery } from './observation';
import { ActionButton } from './action-button';
import { authorizedEntry, displayNames, type CatalogEvidence } from './repository-catalog';
import { formatLocalTime } from './time';

// Host-first Overview. It reads one host-scoped services.inventory({}) snapshot
// and never resolves a repository: an association carries a deployment id only
// when the server already validated a unique exact unit-name prefix, and the
// client still requires that deployment to be available in the current catalog.

export function useHostServicesQuery(options: { hostId: string; connected: boolean; foreground: boolean }) {
  const read = useRpc(servicesInventory);
  return useObservationQuery<ServiceInventory>({
    hostId: options.hostId, deploymentId: 'host', selector: 'services.inventory',
    connected: options.connected, foreground: options.foreground,
    // Inventory diagnostics belong to the latest attempt, even when the rows are retained.
    retainData: (previous, unavailable) => ({ ...previous, problems: unavailable.problems }),
    read: async (): Promise<Observation<ServiceInventory>> => {
      const data = await read({});
      const observedAt = data.observedAt ?? new Date().toISOString();
      // Only a check that actually produced host evidence may be retained as a
      // success. 'off' is a startup permission answer and 'unavailable' is a
      // denied or failed read; neither may later read as this host's last
      // successful observation.
      const succeeded = readingEvidence(data.state);
      return {
        state: data.state === 'partial' ? 'partial' : data.state === 'unavailable' ? 'unavailable' : 'available',
        observedAt, lastSuccessfulAt: succeeded ? observedAt : null,
        data, problems: [],
      };
    },
  });
}

// Configured deployments that this host check actually observed through a
// unique authorized association. Discovery alone never appears here. A check
// that produced no evidence ('off', denied/unavailable) returns null so a
// deployment row never claims "not observed" from a check that failed.
export function observedDeploymentIds(inventory: ServiceInventory | null | undefined): string[] | null {
  if (!inventory || !readingEvidence(inventory.state)) return null;
  return [...new Set(inventory.groups.filter(group => group.association === 'matched' && group.deploymentId !== null).map(group => group.deploymentId!))];
}

// One row per observed group. There is no disclosure, chevron or hidden
// inventory: the row names the group, its verified repository (or unlinked
// display name), the readable worker/scheduler facts and the first failed slot
// without a tap. Raw unit data stays on the diagnostic view, never on a row.
function ServiceRow({ group, health, name, theme, entries, openScreen, showUnlinked, lastSeen, onDetails }: {
  group: InventoryGroup; health: ReturnType<typeof serviceHealth>; name: string; theme: PluginHostProps['theme'];
  entries: DeploymentCatalog['entries'] | null; openScreen: PluginClientContext['openScreen'];
  showUnlinked: boolean;
  // Set only when the whole snapshot is retained after a failed refresh or a
  // disconnect. It lives on the row so the retained facts never read as current
  // once the header has scrolled away.
  lastSeen: string | null;
  onDetails: () => void;
}) {
  const text = { color: theme.colors.foreground };
  const secondary = { ...text, fontSize: 12 };
  const { failure, summary, badge } = health;
  const entry = authorizedEntry(group, entries);
  return <View testID={`orbi-family-${group.label}`} style={{ gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: theme.colors.surface1 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <Text style={{ ...text, fontSize: 16, fontWeight: '600', flexGrow: 1 }}>{name}</Text>
      <StatusBadge theme={theme} {...badge} />
    </View>
    {(failure ?? summary) !== badge.text && <Text style={secondary}>{failure ?? summary}</Text>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      {lastSeen !== null && <Text testID={`orbi-last-seen-${group.label}`} style={secondary}>{`Last seen ${formatLocalTime(lastSeen)}`}</Text>}
      {group.notSetUp && <Text style={secondary}>Not set up: no Orbi config found</Text>}
      {!group.notSetUp && showUnlinked && !entry && <Text style={secondary}>Unlinked</Text>}
      <ActionButton label="Details" accessibilityName={`Details for ${name}`} theme={theme} onPress={onDetails} />
      {entry !== null && <ActionButton label="View repository" accessibilityName={`View repository ${entry.label}`} theme={theme}
        onPress={() => openScreen({ screenId: 'issues', params: { deploymentId: entry.id } })} />}
    </View>
  </View>;
}

function GithubRow({ account, host, theme }: { account: GithubAccount; host: string; theme: PluginHostProps['theme'] }) {
  const text = { color: theme.colors.foreground };
  const budget = (name: 'REST' | 'GraphQL', { remaining, limit, resetAt }: NonNullable<GithubAccount['rest']>) => {
    const low = remaining < limit / 10;
    const reset = low ? new Date(resetAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }) : null;
    return <Text style={low ? { color: theme.colors.statusWarning } : text}>{githubBudgetText(name, remaining, limit, reset)}</Text>;
  };
  return <Text style={text}>{githubAccountText(account, host)}{account.state === 'connected' && <>
    {' · '}{budget('REST', account.rest)}{' · '}{budget('GraphQL', account.graphql)}
  </>}</Text>;
}

function Cleanup({ hostId, hostLabel, theme }: { hostId: string; hostLabel: string; theme: PluginHostProps['theme'] }) {
  const call = useRpc(deploymentsAct);
  const list = useRpc(jobsList);
  // Never restore a confirmation from the host's job history on a new screen.
  const [id, setId] = useState<string>();
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const query = useQuery({
    queryKey: ['paseo-orbi', hostId, 'prune', id], enabled: !!id, retry: false, gcTime: 0,
    queryFn: async () => (await list({})).find(job => job.id === id && job.action === 'prune') ?? null,
    refetchInterval: ({ state }) => state.error || state.data?.state === 'running' ? 5000 : false,
  });
  const job = id && !query.isError ? query.data : null;
  const client = useQueryClient();
  useEffect(() => {
    if (job?.removed) void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'host', 'services.inventory'] });
  }, [client, hostId, job?.removed]);
  const count = job?.candidates?.length ?? 0;
  const label = `Remove ${count} ${count === 1 ? 'item' : 'items'}`;
  async function submit(previewId?: string) {
    setId(undefined);
    setSending(true);
    setNotice('');
    try {
      const result = await call(previewId ? { action: 'prune', previewId } : { action: 'prune' });
      if ('jobId' in result) setId(result.jobId);
      else setNotice(result.refused === 'helper_missing' ? missingHelper(hostLabel) : refusedCopy[result.refused]);
    } catch { setNotice('Cleanup outcome unknown. Preview again.'); }
    finally { setSending(false); }
  }
  return <View style={{ gap: 8 }}>
    <ActionButton theme={theme} label="Clean up" accessibilityName="Clean up" disabled={sending || query.isLoading || job?.state === 'running'}
      onPress={() => void submit()} />
    {(notice || id) && <Text style={{ color: theme.colors.foreground }}>{notice || (job ? jobText(job) : query.isLoading ? 'Checking cleanup…' : 'Cleanup outcome unknown. Preview again.')}</Text>}
    {job?.state === 'succeeded' && count > 0 && <>
      <Text style={{ color: theme.colors.foreground }}>Cleanup affects all deployments on this host.</Text>
      <ActionButton theme={theme} variant="danger" label={label} accessibilityName={label} onPress={() => void submit(job.id)} />
    </>}
  </View>;
}

function UpdateAll({ hostId, hostLabel, theme }: { hostId: string; hostLabel: string; theme: PluginHostProps['theme'] }) {
  const call = useRpc(deploymentsAct);
  const list = useRpc(jobsList);
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const jobs = useQuery({ queryKey: ['paseo-orbi', hostId, 'jobs.list', 'update_all'], retry: false,
    queryFn: async () => (await list({})).find(job => job.action === 'update_all') ?? null,
    refetchInterval: ({ state }) => state.error || state.data?.state === 'running' ? 5000 : false });
  const job = jobs.data;
  useEffect(() => {
    if (!job?.endedAt) return;
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'catalog', 'deployments.list'] });
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'host', 'services.inventory'] });
  }, [client, hostId, job?.endedAt]);
  async function submit() {
    setConfirm(false);
    setSending(true);
    setNotice('');
    try {
      const result = await call({ action: 'update_all' });
      if ('refused' in result) setNotice(result.refused === 'helper_missing' ? missingHelper(hostLabel) : refusedCopy[result.refused]);
    } catch { setNotice(creation.unknown); }
    await jobs.refetch();
    setSending(false);
  }
  const text = { color: theme.colors.foreground };
  return <View style={{ gap: 8 }}>
    {confirm ? <>
      <Text style={text}>Waits up to 50 minutes for running work to finish, then updates each deployment's engine and starts it again.</Text>
      <ActionButton theme={theme} label="Confirm update all" accessibilityName="Confirm update all" onPress={() => void submit()} />
      <ActionButton theme={theme} label="Cancel" accessibilityName="Cancel" onPress={() => setConfirm(false)} />
    </> : <ActionButton theme={theme} label="Update all" accessibilityName="Update all" busy={sending}
      disabled={job?.state === 'running'} onPress={() => setConfirm(true)} />}
    {notice && <Text accessibilityRole="alert" style={text}>{notice}</Text>}
    {jobs.isError ? <Text style={text}>Couldn't check job progress. Retrying…</Text> : job && <>
      <Text style={text}>{jobText(job)}</Text>
      {job.deployments?.map((row, index) => <Text key={index} style={text}>{updateRowText(row)}</Text>)}
    </>}
  </View>;
}

// The Services screen owns the observed host inventory list. It is scoped to the
// selected host, shows every observed group failures first, and hands one group
// at a time to the diagnostic view.
export function HostServices({ hostId, hostLabel, theme, compact, connected, foreground, entries, catalogUnconfigured, catalogEvidence, openScreen, query, refreshHost, removed, selected, creating, repositoryBlock }: {
  hostId: string; hostLabel: string; theme: PluginHostProps['theme']; compact: boolean;
  connected: boolean; foreground: boolean;
  entries: DeploymentCatalog['entries'] | null; catalogUnconfigured: boolean;
  // The one shared repository block (discovery notice) belongs to the list,
  // immediately above the rows, so host identity and service status lead.
  repositoryBlock?: ReactNode;
  // The shell's explicit repository-catalog evidence for this host: a match may
  // only be stated as absent, unavailable or confirmed from a settled read.
  catalogEvidence: CatalogEvidence;
  openScreen: PluginClientContext['openScreen'];
  refreshHost: () => Promise<void>;
  query: ReturnType<typeof useHostServicesQuery>;
  removed?: string;
  selected?: string;
  creating: boolean;
}) {
  const text = { color: theme.colors.foreground };
  const readAccount = useRpc(githubAccount);
  const manual = useRef(false);
  const active = connected && foreground && !creating && !selected;
  const removal = useQueryClient().getQueryData<Job>(['paseo-orbi', hostId, 'remove', removed]);
  const onSelect = (service: string) => openScreen({ screenId: 'services', params: { service } });
  const account = useQuery({
    queryKey: ['paseo-orbi', hostId, 'host', 'github.account'], enabled: active, retry: false,
    queryFn: () => {
      const input = manual.current ? { manualRefresh: true } : {};
      manual.current = false;
      return readAccount(input);
    },
    // A host cache hit may already be partway through its minute.
    refetchInterval: ({ state }) => state.data && !state.error
      ? Math.max(1000, Math.min(60000, Date.parse(state.data.observedAt) + 60000 - Date.now())) : 60000,
  });
  const refreshAccount = () => {
    if (!active) return;
    manual.current = true;
    void account.refetch();
  };
  const observation = query.observation;
  const data = observation?.data ?? null;
  // The claim decides what this reading may say and publish; the sentences, word
  // mapping, testIDs and problem rendering below stay exactly as they were.
  const claim = claimOf(observation, { connected, foreground });
  const families = data?.groups ?? [];
  const names = displayNames(families, entries);
  const stale = claim.stale;
  const complete = data !== null && runtimeComplete(data);
  if (creating) return <NewDeployment key={hostId} hostId={hostId} hostLabel={hostLabel} theme={theme}
    active={connected && foreground} onBack={() => openScreen({ screenId: 'services' })} onSelect={onSelect}
    linked={repo => families.find(group => authorizedEntry(group, entries)?.repo.toLowerCase() === repo.toLowerCase())?.label} />;
  if (selected) {
    const group = families.find(candidate => candidate.label === selected) ?? null;
    return <ServiceDetails key={`${hostId}:${selected}`} reachable={claim.reach} hostId={hostId} hostLabel={hostLabel} theme={theme} group={group} complete={complete}
      name={group === null ? null : names.get(group.label)!} entries={entries} openScreen={openScreen}
      lastSeen={stale ? observation!.lastSuccessfulAt : null} catalogEvidence={catalogEvidence} />;
  }
  const rows = families.map(group => ({ group, health: serviceHealth(group, complete) }));
  rows.sort((a, b) => a.health.rank - b.health.rank || (a.group.label < b.group.label ? -1 : a.group.label > b.group.label ? 1 : 0));
  const attention = rows.filter(row => !row.group.notSetUp && row.health.failure !== null && row.group.units.some(unit =>
    !unit.auxiliary && unit.runtime && !['not-found', 'masked'].includes(unit.runtime.loadState))).length;
  const off = claim.state === 'off';
  // A confirmed unconfigured catalog explains the missing repository detail once
  // on the Services screen instead of repeating a badge on every row. 'off' shows
  // no service rows at all, so the explanation belongs to the rows this state shows.
  const unconfigured = catalogUnconfigured && !off;
  // A first read that already failed is a settled 'unavailable', not progress,
  // and only fresh evidence may publish a count: off/loading, unavailable, stale
  // and offline are undecided, not empty.
  const state = claim.state;
  const current = claim.count;
  const absence = claim.absence;
  const problems = [...(data?.problems ?? []), ...(observation?.problems ?? [])];
  const limited = (data?.problems ?? []).some(problem => ['malformed_record', 'read_limit', 'row_limit'].includes(problem.code));
  const failed = (data?.problems ?? []).some(problem => ['process_failed', 'process_timeout', 'process_limit'].includes(problem.code));
  // Retained rows keep their last observed facts, labelled per row; no count or
  // absence claim survives a failed refresh or disconnect.
  const lastSeen = stale ? observation!.lastSuccessfulAt : null;
  // A payload that answered 'unavailable' and a first read that failed both mean
  // the same settled fact. A disconnected host owns its own 'Offline' line
  // instead of repeating this sentence; paused background reads keep it, so the
  // sentence every state shows stays exactly as it was before the claim.
  const unavailable = claim.state === 'unavailable'
    && (claim.payload !== null || (connected && claim.envelope !== null));
  const copies = [
    absence && families.length === 0 ? 'No Orbi units found.' : '',
    current && claim.payload === 'partial' && families.length === 0 ? 'Partial · no units confirmed; units may be missing.' : '',
    current && claim.payload === 'partial' && families.length > 0 ? 'Partial · units may be missing.' : '',
    unavailable ? 'Unavailable · current activity unknown.' : '',
    claim.reading ? 'Reading services…' : '',
    stale ? `Last success: ${formatLocalTime(observation!.lastSuccessfulAt!)}` : '',
    failed ? 'Read failed · check systemd/DBus access.' : '',
    limited ? 'Read limited · units may be missing.' : '',
  ].filter(Boolean);
  const panel = { gap: compact ? 8 : 12 };
  return <View testID="orbi-host-services" style={panel}>
    {removed && removal?.state === 'succeeded' && <Text style={text}>{jobText(removal)}</Text>}
    <Section theme={theme} title={`Services · ${hostLabel}`} headingID="orbi-services-heading" claim={claim} observedAt={null}
      status={off ? 'Service check off · activity unknown' : stale ? 'Stale · current activity unknown' : `Services: ${statusWord(state, connected)}`}
      refreshName="Refresh services" refreshing={query.refreshing || account.isFetching} refreshDisabled={!query.canRefresh}
      onRefresh={off ? undefined : () => { void refreshHost(); refreshAccount(); }}>
      {!catalogUnconfigured && <ActionButton theme={theme} label={creation.title} accessibilityName={creation.title}
        disabled={!active} onPress={() => openScreen({ screenId: 'services', params: { create: 'true' } })} />}
      {active && <Cleanup key={`cleanup:${hostId}`} hostId={hostId} hostLabel={hostLabel} theme={theme} />}
      {!catalogUnconfigured && active && <UpdateAll key={hostId} hostId={hostId} hostLabel={hostLabel} theme={theme} />}
      {active && account.isSuccess && !account.isFetching && <GithubRow account={account.data} host={hostLabel} theme={theme} />}
      {off && active && <ActionButton label={refreshGithubText} accessibilityName={refreshGithubText} theme={theme} busy={account.isFetching} onPress={refreshAccount} />}
      {current && families.length > 0 && <Text testID="orbi-attention-count" style={text}>{`${attention} of ${families.length} ${claim.payload === 'partial' ? 'observed ' : ''}groups ${attention === 1 ? 'needs' : 'need'} attention`}</Text>}
    </Section>
    {!connected && <Text style={text}>Offline · current activity unknown</Text>}
    {connected && !foreground && <Text style={text}>The app is in the background. Host service reads are paused.</Text>}
    <ProblemDiagnostics theme={theme} problems={problems} />
    {copies.map(copy => <Text key={copy} style={text}>{copy}</Text>)}
    {repositoryBlock}
    {rows.map(({ group, health }) => <ServiceRow health={health} key={`${hostId}:${group.label}`} group={group} name={names.get(group.label)!}
      theme={theme} entries={entries} openScreen={openScreen} showUnlinked={!unconfigured && catalogEvidence === 'confirmed'} lastSeen={lastSeen}
      onDetails={() => onSelect(group.label)} />)}
  </View>;
}
