import { useQuery, useQueryClient } from '@tanstack/react-query';
import { githubAccount, type GithubAccount } from '../shared/github-account';
import { NewDeployment } from './new-deployment';
import { deploymentsAct, jobsList, type Job } from '../shared/jobs';
import { jobText, updateRowText, missingHelper, refusedCopy, creation, githubAccountText, githubBudgetText } from '../shared/copy';
import { useEffect, useState, useRef } from 'react';
import type { PluginClientContext, PluginHostProps, PluginScreenProps } from '@getpaseo/plugin/client';
import { useRpc } from '@getpaseo/plugin/client';
import { Text, View } from 'react-native';
import type { DeploymentCatalog, Observation } from '../shared/common';
import { servicesInventory, type ServiceInventory } from '../shared/services';
import { ServiceDetails } from './service-details';
import { Sheet } from './ui';
import { runtimeComplete } from '../shared/service-state';
import { claimOf, readingEvidence, useObservationQuery } from './observation';
import { ActionButton } from './action-button';
import { authorizedEntry, displayNames, type CatalogEvidence } from './repository-catalog';

// Detail and creation use the full host inventory, not the board summary.
// An association carries a deployment id only
// when the server already validated a unique exact unit-name prefix, and the
// client still requires that deployment to be available in the current catalog.

function useHostServicesQuery(options: { hostId: string; connected: boolean; foreground: boolean }) {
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

function useCleanup({ hostId, hostLabel, theme }: { hostId: string; hostLabel: string; theme: PluginHostProps['theme'] }) {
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
    if (job?.removed) void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'host'] });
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
  const busy = sending || query.isLoading || job?.state === 'running';
  const item = { id: 'cleanup', title: 'Clean up', disabled: busy, onPress: () => void submit() };
  const result = <>
    {(notice || id) && <Text style={{ color: theme.colors.foreground }}>{notice || (job ? jobText(job) : query.isLoading ? 'Checking cleanup…' : 'Cleanup outcome unknown. Preview again.')}</Text>}
    {job?.state === 'succeeded' && count > 0 && <>
      <Text style={{ color: theme.colors.foreground }}>Cleanup affects all deployments on this host.</Text>
      <ActionButton theme={theme} variant="danger" label={label} accessibilityName={label} onPress={() => void submit(job.id)} />
    </>}
  </>;
  return { item, result };
}

function useUpdateAll({ hostId, hostLabel, theme }: { hostId: string; hostLabel: string; theme: PluginHostProps['theme'] }) {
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
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'host'] });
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
  const item = { id: 'update', title: 'Update all', disabled: sending || job?.state === 'running', onPress: () => setConfirm(true) };
  const result = <>
    {confirm && <>
      <Text style={text}>Waits up to 50 minutes for running work to finish, then updates each deployment's engine and starts it again.</Text>
      <ActionButton theme={theme} label="Confirm update all" accessibilityName="Confirm update all" onPress={() => void submit()} />
      <ActionButton theme={theme} label="Cancel" accessibilityName="Cancel" onPress={() => setConfirm(false)} />
    </>}
    {notice && <Text accessibilityRole="alert" style={text}>{notice}</Text>}
    {jobs.isError ? <Text style={text}>Couldn't check job progress. Retrying…</Text> : job && <>
      <Text style={text}>{jobText(job)}</Text>
      {job.deployments?.map((row, index) => <Text key={index} style={text}>{updateRowText(row)}</Text>)}
    </>}
  </>;
  return { item, result };
}

type HostProps = { hostId: string; hostLabel: string; theme: PluginHostProps['theme']; openScreen: PluginClientContext['openScreen'] };

export function HostActions(props: HostProps & { removed?: string }) {
  const { theme, hostId, openScreen, removed } = props;
  const [open, setOpen] = useState(false);
  const update = useUpdateAll(props);
  const cleanup = useCleanup(props);
  const removal = useQueryClient().getQueryData<Job>(['paseo-orbi', hostId, 'remove', removed]);
  return <>
    <ActionButton theme={theme} label="Host" accessibilityName="Host" onPress={() => setOpen(true)} />
    <Sheet theme={theme} title="Host" open={open} onOpenChange={setOpen} items={[
      { id: 'create', title: creation.title, onPress: () => openScreen({ screenId: 'services', params: { create: 'true' } }) },
      update.item, cleanup.item,
    ]} />
    {removed && removal?.state === 'succeeded' && <Text style={{ color: theme.colors.foreground }}>{jobText(removal)}</Text>}
    {update.result}
    {cleanup.result}
  </>;
}

export function useAccount({ hostId, hostLabel, theme }: HostProps, active: boolean) {
  const readAccount = useRpc(githubAccount);
  const manual = useRef(false);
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
  return { refreshing: account.isFetching, refresh: refreshAccount,
    footer: active && account.isSuccess && !account.isFetching && <GithubRow account={account.data} host={hostLabel} theme={theme} /> };
}

export function HostServices({ hostId, hostLabel, theme, connected, foreground, entries, catalogEvidence, openScreen, navigation, selected, creating }: HostProps & {
  connected: boolean; foreground: boolean; entries: DeploymentCatalog['entries'] | null; catalogEvidence: CatalogEvidence;
  navigation?: PluginScreenProps['navigation']; selected?: string; creating: boolean;
}) {
  const onSelect = (service: string) => openScreen({ screenId: 'services', params: { service } });
  const { observation } = useHostServicesQuery({ hostId, connected, foreground });
  const data = observation?.data ?? null;
  const claim = claimOf(observation, { connected, foreground });
  const families = data?.groups ?? [];
  const names = displayNames(families, entries);
  const stale = claim.stale;
  const complete = data !== null && runtimeComplete(data);
  if (creating) return <NewDeployment key={hostId} hostId={hostId} hostLabel={hostLabel} theme={theme}
    active={connected && foreground} onBack={() => openScreen({ screenId: 'services' })} onSelect={onSelect}
    linked={repo => families.find(group => authorizedEntry(group, entries)?.repo.toLowerCase() === repo.toLowerCase())?.label} />;
  if (selected) {
    if (claim.reading) return <Text style={{ color: theme.colors.foreground }}>Reading services…</Text>;
    const group = families.find(candidate => candidate.label === selected) ?? null;
    return <ServiceDetails navigation={navigation} key={`${hostId}:${selected}`} reachable={claim.reach} hostId={hostId} hostLabel={hostLabel} theme={theme} group={group} complete={complete}
      name={group === null ? null : names.get(group.label)!} entries={entries} openScreen={openScreen}
      lastSeen={stale ? observation!.lastSuccessfulAt : null} catalogEvidence={catalogEvidence} />;
  }
  return null;
}
