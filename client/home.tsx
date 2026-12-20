import { useRpc, type PluginClientContext, type PluginScreenProps } from '@getpaseo/plugin/client';
import { useQuery } from '@tanstack/react-query';
import { Text, View } from 'react-native';
import { attentionList, type AttentionList } from '../shared/attention';
import type { DeploymentCatalog, Observation } from '../shared/common';
import { explainReasonText, failureText, labelText } from '../shared/copy';
import { deploymentsConfig, fleetRead } from '../shared/fleet';
import { issuesList } from '../shared/issues';
import { runsList, type RunSummary } from '../shared/runs';
import type { ServiceInventory } from '../shared/services';
import type { DeploymentStatus } from '../shared/status';
import { ActionButton } from './action-button';
import { isTemplate, slotState } from './copy';
import { GitHubEvidenceLink } from './github-evidence-link';
import { claimOf, repairGuidance, useObservationQuery, type Reach } from './observation';
import { observedDeploymentIds } from './services';
import { ProblemDiagnostics, relativeTime, Row, Section } from './ui';

const title = (issue: { number: number; title: string }) => `#${issue.number} ${issue.title}`;
const capitalize = (word: string) => word[0].toUpperCase() + word.slice(1);
function reason(row: AttentionList['records'][number]) {
  if (row.class === 'recovering') return 'Waiting for checks on the base branch to recover.';
  return row.failure ? failureText(row.failure.reason_code) : row.question?.question || labelText(row.label.slice(3).replaceAll('-', '_'));
}

function progress(runs: RunSummary[]) {
  const stage = runs.find(run => run.stage)?.stage;
  const latest = runs.flatMap(run => [...run.observations, ...run.sessions])
    .flatMap(({ at, kind }) => at && kind ? [{ at, kind }] : [])
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const age = latest && relativeTime(latest.at);
  return [stage && capitalize(stage), age && `${capitalize(latest.kind)} ${age}`].filter(Boolean).join(' · ') || 'Activity unavailable';
}

function waitingReason(item: DeploymentStatus['active'][number], runs: RunSummary[]) {
  if (item.labels.includes('ai-awaiting-merge')) return labelText('awaiting_merge');
  if (item.state === 'checks_pending' || runs.some(run => run.issue === item.number && run.stage === 'checks')) return explainReasonText('checks_pending');
  return 'No worker holds this issue. The reason is unknown.';
}

export function Home({ theme, hostId, selected, inventory, refreshHost, openScreen, ...reach }: Reach & {
  theme: PluginScreenProps['theme']; hostId: string; selected: DeploymentCatalog['entries'][number];
  refreshHost?: () => Promise<void>; inventory?: Observation<ServiceInventory>; openScreen: PluginClientContext['openScreen'];
}) {
  const { id: deploymentId, repo } = selected;
  const scope = { hostId, deploymentId, ...reach };
  const readAttention = useRpc(attentionList);
  const readFleet = useRpc(fleetRead);
  const readRuns = useRpc(runsList);
  const readIssues = useRpc(issuesList);
  const readConfig = useRpc(deploymentsConfig);
  const attention = useObservationQuery<AttentionList>({ ...scope, selector: `attention.list:${repo}`, read: async () => {
    const data = await readAttention({ deploymentId });
    const now = new Date().toISOString();
    return { state: data.complete ? 'available' : 'partial', observedAt: now, lastSuccessfulAt: now, data, problems: data.problems };
  } });
  const fleet = useObservationQuery({ ...scope, selector: `fleet.read:${repo}`, read: () => readFleet({ deploymentId }) });
  const runs = useObservationQuery({ ...scope, selector: `runs.list:${repo}:scope`, read: () => readRuns({ deploymentId }) });
  const merged = useObservationQuery({ ...scope, selector: `issues.list:${repo}:closed:ai-merged:1`,
    read: () => readIssues({ deploymentId, page: 1, state: 'closed', label: 'ai-merged' }) });
  const config = useQuery({
    queryKey: ['paseo-orbi', hostId, deploymentId, `deployments.config:${repo}`], queryFn: () => readConfig({ deploymentId }),
    enabled: reach.connected && reach.foreground, staleTime: 300000, gcTime: 300000, retry: false,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const section = (observation?: Observation<unknown>) => ({ theme, claim: claimOf(observation, reach), observedAt: observation?.lastSuccessfulAt ?? null });
  const text = { color: theme.colors.foreground };
  const attentionSection = section(attention.observation);
  const attentionProblem = attention.observation?.problems[0];
  const attentionData = attention.observation?.data;
  const needs = attentionData?.records.filter(row => row.class === 'needs_you') ?? [];
  const recovering = attentionData?.records.filter(row => row.class === 'recovering') ?? [];
  const snapshot = fleet.observation?.data;
  const status = snapshot?.status;
  const held = status?.slots.filter(slot => slot.held && (!slot.repo || slot.repo === repo)) ?? [];
  const idle = status?.slots.filter(slot => !slot.held).length ?? 0;
  const waiting = status?.active.filter(item => !held.some(slot => slot.issue === item.number) && !recovering.some(row => row.number === item.number)) ?? [];
  const runRows = runs.observation?.data ?? [];
  const row = (issue: { number: number; title: string }, meta: string, prefix = '') =>
    <Row key={issue.number} theme={theme} title={prefix + title(issue)} meta={meta}
      onPress={() => openScreen({ screenId: 'issues', params: { deploymentId, issue: String(issue.number) } })} />;
  const observed = observedDeploymentIds(inventory?.data)?.includes(deploymentId);
  const timers = observed ? inventory?.data?.groups.find(group => group.deploymentId === deploymentId)
    ?.units.filter(unit => unit.kind === 'timer' && !unit.auxiliary && !isTemplate(unit)) : undefined;
  const capacity = config.data?.keys.max_concurrency;
  const dispatch = config.data?.keys.dispatch_label;
  return <View testID="orbi-home" style={{ gap: 16 }}>
    <Text style={text}>{`Repository: ${selected.label} (${repo})`}</Text>
    <Section title="Needs you" {...attentionSection} onRefresh={attentionProblem ? async () => { await refreshHost?.(); void attention.refresh(); } : undefined}
      refreshDisabled={!attention.canRefresh} refreshing={attention.refreshing}>
      {needs.map(item => <View key={item.number} style={{ gap: 4 }}>
        {row(item, reason(item))}
        <GitHubEvidenceLink theme={theme} repo={repo} number={item.number} kind="issues" url={item.url} questionUrl={item.questionUrl} />
      </View>)}
      {attentionData?.complete === false && <Text style={text}>Some issues could not be read</Text>}
      <ProblemDiagnostics theme={theme} problems={attention.observation?.problems} />
      {attentionProblem && <Text style={text}>{repairGuidance[attentionProblem.code] ?? 'Try Refresh again later.'}</Text>}
      {attentionData?.complete && !needs.length && attentionSection.claim.reach && attentionSection.claim.state === 'available' && <Text style={text}>Nothing needs you.</Text>}
    </Section>
    <Section title="Running now" {...section(fleet.observation)} onRefresh={async () => { await refreshHost?.(); void fleet.refresh(); void runs.refresh(); }}
      refreshDisabled={!fleet.canRefresh || !runs.canRefresh} refreshing={fleet.refreshing || runs.refreshing}>
      <ProblemDiagnostics theme={theme} problems={fleet.observation?.problems} />
      {fleet.observation?.problems.map(({ code }, i) => repairGuidance[code] && <Text key={i} style={text}>{repairGuidance[code]}</Text>)}
      {claimOf(runs.observation, reach).stale && <Text style={text}>Run activity is stale.</Text>}
      {held.map(slot => {
        const issue = status?.active.find(item => item.number === slot.issue)
          ?? (status?.confirmed?.number === slot.issue ? status.confirmed : null);
        return issue ? row(issue, progress(runRows.filter(run => run.issue === slot.issue)), `Slot ${slot.slot} · `)
          : <Text key={slot.slot} style={text}>{`Slot ${slot.slot} · ${slot.issue ? `#${slot.issue}` : 'Held'}`}</Text>;
      })}
      {idle > 0 && <Text style={text}>{`${idle} slot${idle === 1 ? '' : 's'} idle`}</Text>}
    </Section>
    <Section title="Waiting" {...section(fleet.observation)}>
      {recovering.map(item => row(item, reason(item)))}
      {waiting.map(item => row(item, waitingReason(item, runRows)))}
    </Section>
    <Section title="Next up" {...section(fleet.observation)}>
      {status?.ready && row(status.ready, 'Ready')}
    </Section>
    <Section title="Recently merged" {...section(merged.observation)}>
      {merged.observation?.data?.records.slice(0, 5).map(item => row(item, 'Merged'))}
    </Section>
    <Section title="Deployment" {...section(inventory)}>
      <Text style={text}>{`Scheduler: ${timers?.length ? [...new Set(timers.map(timer => slotState(timer, true)))].join(' · ') : 'Unknown'}`}</Text>
      <Text style={text}>{`Capacity: ${capacity && 'value' in capacity ? capacity.value : snapshot?.configuredCapacity ?? 'Unknown'}`}</Text>
      <Text style={text}>{`Dispatch label: ${dispatch && 'value' in dispatch ? dispatch.value : 'Unknown'}`}</Text>
      <ActionButton theme={theme} label="View services" accessibilityName="View services" onPress={() => openScreen({ screenId: 'services', params: { deploymentId } })} />
    </Section>
  </View>;
}
