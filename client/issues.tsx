import { ActionButton } from './action-button';
import { LabeledInput, Row, Section } from './ui';
import { labelText } from '../shared/copy';
import { useState } from 'react';
import { useIssueExplanation } from './issue-explanation';
import { Pressable, Text, View } from 'react-native';
import { useRpc, type PluginClientContext, type PluginScreenProps } from '@getpaseo/plugin/client';
import { issuesList, issuesGet, issueBrowseStates, issueBrowseStateTitle, issueLabelShortcuts, validIssueLabel, type IssueBrowseState, type IssueDetail, type IssuePage } from '../shared/issues';
import { waitGuidance } from '../shared/blockers';
import { claimOf, ObservationView, repairGuidance, statusWord, useObservationQuery } from './observation';
import { GitHubEvidenceLink } from './github-evidence-link';
import { LabelChips } from './label-chip';
import { formatLocalTime } from './time';

type Props = { deploymentLabel: string; deploymentId: string; hostId: string; repo: string; connected: boolean; foreground: boolean; theme: PluginScreenProps['theme']; openScreen: PluginClientContext['openScreen'];
  // Work's Inspect action opens this screen with one exact issue already selected.
  initialIssue?: number | null };
function Detail({ data, ...props }: Props & { data: IssueDetail }) {
  const text = { color: props.theme.colors.foreground };
  // Only a complete report establishes the current run; any other read stays inert text.
  const reportedRun = data.reports.complete ? data.reports.selectedRunId : null;
  return <View>
    <Text style={text}>#{data.issue.number}: {data.issue.state} — {data.issue.badge ?? 'no lifecycle label'} ({data.issue.provenance})</Text>
    <LabelChips labels={data.issue.labelDetails} />
    <Text style={text}>Merge evidence: {data.mergeEvidence}. Receipts and labels alone do not verify a merge.</Text>
    <Text style={text}>Dependencies: {!data.dependencies.complete ? 'unknown / incomplete or unavailable' : data.dependencies.records.some(r => r.githubState === 'open') ? 'blocked by open issues' : 'no open blockers observed'}</Text>
    {data.dependencies.records.map(dependency => <Text key={dependency.number} style={text}>#{dependency.number} {dependency.title} ({dependency.githubState})</Text>)}
    {reportedRun
      ? <Pressable accessibilityRole="button" accessibilityLabel={`Inspect run ${reportedRun} in Runs`} onPress={() => props.openScreen({ screenId: 'runs', params: { deploymentId: props.deploymentId, issue: String(data.issue.number), runId: reportedRun } })}>
        <Text style={text}>{`Reported run: ${reportedRun}; reports complete — open in Runs`}</Text>
      </Pressable>
      : <Text style={text}>Reported run: {data.reports.selectedRunId ?? 'unknown'}; reports {data.reports.complete ? 'complete' : 'incomplete — current run not established; retained evidence may be stale'}</Text>}
    {data.reports.attribution && <Text style={text}>Run attribution: {data.reports.attribution.repo}#{data.reports.attribution.issue}, comment {data.reports.attribution.commentId}, updated {formatLocalTime(data.reports.attribution.updatedAt)}</Text>}
    <Text style={text}>Progress: {data.reports.progress.status}{data.reports.progress.status === 'available' ? `; reported stage: ${data.reports.progress.data.step ?? 'unknown'} (not live execution; GitHub facts take precedence)` : ''}</Text>
    <Text style={text}>Failure: {data.reports.failure.status}{data.reports.failure.status === 'available' ? `; ${data.reports.failure.data.reason_code}; action: ${data.reports.failure.data.action_code}` : ''}</Text>
    <Text style={text}>Scene: {data.reports.scene.status}; Base CI: {data.reports.baseCi.status}; Receipt: {data.reports.mergedReceipt.status}</Text>
    {data.reports.scene.status === 'available' && <Text style={text}>Scene review_round: {data.reports.scene.data.review_round}</Text>}
    {data.reports.baseCi.status === 'available' && <Text style={text}>Base CI: {data.reports.baseCi.data.state}; PR #{data.reports.baseCi.data.pr}</Text>}
    {data.reports.baseCi.status === 'available' && <Text style={text}>{waitGuidance(data.reports.baseCi.data.state)}</Text>}
    {data.reports.mergedReceipt.status === 'available' && <Text style={text}>Reported receipt: merge_commit {data.reports.mergedReceipt.data.merge_commit}; review_rounds {data.reports.mergedReceipt.data.review_rounds}; commits {data.reports.mergedReceipt.data.commits}; external_commits {data.reports.mergedReceipt.data.external_commits}; run_id {data.reports.mergedReceipt.data.run_id}</Text>}
    <Text style={text}>PR identity: {data.reports.prIdentity.status}{data.reports.prIdentity.status === 'available' ? `; ${data.reports.prIdentity.url} (${data.reports.prIdentity.source})` : ''}</Text>
    {data.reports.prIdentity.status === 'available' && <GitHubEvidenceLink
      key={JSON.stringify([props.hostId, props.deploymentId, props.repo, 'pull', data.reports.prIdentity.number])}
      repo={props.repo} kind="pull" number={data.reports.prIdentity.number} url={data.reports.prIdentity.url} theme={props.theme} />}
    {(['progress', 'failure', 'scene', 'baseCi', 'mergedReceipt'] as const).map(key => {
      const attr = data.reports[key].attribution;
      return attr ? <Text key={key} style={text}>{key}: {attr.repo}#{attr.issue}, comment {attr.commentId}, updated {formatLocalTime(attr.updatedAt)}</Text> : null;
    })}
  </View>;
}
export function Issues(props: Props) {
  const issue = props.initialIssue ?? null;
  const explanation = useIssueExplanation(props, issue);
  const read = useRpc(issuesGet);
  const detail = useObservationQuery<IssueDetail>({ ...props, connected: props.connected && issue !== null, selector: `issues.get:${props.repo}:${issue}`,
    read: () => read({ deploymentId: props.deploymentId, issue: issue! }) });
  if (issue === null) return <IssueList {...props} />;
  return <View>
    <Text style={{ color: props.theme.colors.foreground }}>Issue #{issue}</Text>
    <ObservationView connected={props.connected} foreground={props.foreground} {...detail} refresh={() => { void explanation.refresh(); return detail.refresh(); }} theme={props.theme} refreshLabel="Refresh selected issue" repair>{data => <>
      <Text style={{ color: props.theme.colors.foreground }}>{data.issue.title}</Text>
      <GitHubEvidenceLink key={issue} repo={props.repo} kind="issues" number={issue} url={data.issue.url} theme={props.theme} />
      <Detail data={data} {...props} />
    </>}</ObservationView>
    {explanation.section}
  </View>;
}

function stage(badge: string | null, state: string) {
  if (!badge?.startsWith('ai-') || badge === 'ai-planning' || badge === 'ai-paused') return state;
  return labelText(badge === 'ai-ready' ? 'queue' : badge.slice(3).replaceAll('-', '_'));
}

function IssueList(props: Props) {
  const { theme, deploymentId } = props;
  const [page, setPage] = useState(1);
  const [browseState, setBrowseState] = useState<IssueBrowseState>('open');
  const [label, setLabel] = useState<string | null>(null);
  const [menu, setMenu] = useState<'state' | 'label' | 'other' | null>(null);
  const [draft, setDraft] = useState('');
  const [issueText, setIssueText] = useState('');
  const read = useRpc(issuesList);
  const query = useObservationQuery<IssuePage>({ ...props, selector: `issues.list:${props.repo}:${browseState}:${label ?? ''}:${page}`,
    read: () => read({ deploymentId, page, state: browseState, ...(label === null ? {} : { label }) }) });
  const applyFilter = (state: IssueBrowseState, next: string | null) => {
    setBrowseState(state); setLabel(next); setPage(1); setMenu(null);
  };
  const open = (issue: number) => props.openScreen({ screenId: 'issues', params: { deploymentId, issue: String(issue) } });
  const lookup = /^[1-9][0-9]*$/.test(issueText) && Number.isSafeInteger(Number(issueText));
  const validDraft = validIssueLabel(draft);
  const observation = query.observation;
  const data = observation?.data;
  const claim = claimOf(observation, props);
  const limit = data?.hasNextPage && page === 10;
  const status = statusWord(claim.state, props.connected);
  const text = { color: theme.colors.foreground };
  const line = { flexDirection: 'row', gap: 8 } as const;
  const stateTitle = (state: IssueBrowseState) => state === 'all' ? 'All' : issueBrowseStateTitle(state);
  return <Section title={`Issues · ${props.deploymentLabel} (${props.repo})`} theme={theme} claim={claim} observedAt={observation?.observedAt ?? null}
    status={limit && status === 'Current' ? 'Limit' : status} refreshName="Refresh issue page" refreshing={query.refreshing}
    refreshDisabled={!query.canRefresh} onRefresh={() => { void query.refresh(); }}>
    <View style={line}>
      <View style={{ flex: 1 }}><LabeledInput theme={theme} label="Issue number" value={issueText} onChangeText={setIssueText} keyboardType="number-pad" /></View>
      <ActionButton theme={theme} label="Open" accessibilityName="Open" disabled={!lookup} style={{ alignSelf: 'flex-end' }} onPress={() => open(Number(issueText))} />
    </View>
    <View testID="orbi-issue-filters" style={line}>
      <ActionButton theme={theme} label={`${stateTitle(browseState)} ▾`} accessibilityName={`State: ${stateTitle(browseState)}`} expanded={menu === 'state'} onPress={() => setMenu(menu === 'state' ? null : 'state')} />
      <ActionButton theme={theme} label={`${label ?? 'All labels'} ▾`} accessibilityName={`Label: ${label ?? 'All labels'}`} style={{ flexShrink: 1 }} expanded={menu === 'label'} onPress={() => setMenu(menu === 'label' ? null : 'label')} />
    </View>
    {menu === 'state' && <View style={{ ...line, flexWrap: 'wrap' }}>
      {issueBrowseStates.map(next => <ActionButton key={next} theme={theme} label={stateTitle(next)} accessibilityName={`Browse ${next} issues`} selected={browseState === next} onPress={() => applyFilter(next, label)} />)}
    </View>}
    {menu === 'label' && <View style={{ ...line, flexWrap: 'wrap' }}>
      {[null, ...issueLabelShortcuts].map(next => <ActionButton key={next ?? 'all'} theme={theme} label={next ?? 'All labels'} accessibilityName={next === null ? 'All labels' : `Filter by label ${next}`} selected={label === next} onPress={() => applyFilter(browseState, next)} />)}
      <ActionButton theme={theme} label="Other label…" accessibilityName="Other label…" onPress={() => { setDraft(label ?? ''); setMenu('other'); }} />
    </View>}
    {menu === 'other' && <>
      <LabeledInput theme={theme} label="Exact label filter" value={draft} onChangeText={setDraft} autoCapitalize="none" />
      {draft && !validDraft ? <Text accessibilityRole="alert" style={text}>A label filter is 1-100 printable characters and cannot contain commas.</Text> : null}
      <ActionButton theme={theme} label="Apply" accessibilityName="Apply label filter" disabled={!validDraft} onPress={() => applyFilter(browseState, draft)} />
    </>}
    {!!observation?.problems.length && <Text accessibilityRole="alert" style={text}>{observation.problems.map(p => `${p.source}: ${p.code}`).join('; ')}</Text>}
    {[...new Set(observation?.problems.flatMap(({ code }) => repairGuidance[code] ?? []))].map(message => <Text key={message} style={text}>{message}</Text>)}
    {data && <>
      {!data.records.length && <Text style={text}>{data.hasNextPage
        ? 'No issues on this observed page. Pull-request entries are excluded; continue to the next page.'
        : 'No issues on this observed page.'}</Text>}
      {data.records.map(issue => <View key={issue.number} style={{ gap: 4 }}>
        <Row theme={theme} title={`#${issue.number} ${issue.title}`} meta={`${stage(issue.badge, issue.state)} · ${updatedAge(issue.updatedAt)}`} onPress={() => open(issue.number)} />
        <LabelChips labels={issue.labelDetails} />
        {issue.warning && <Text style={text}>Evidence warning: conflicting lifecycle labels.</Text>}
      </View>)}
      <View style={{ ...line, alignItems: 'center', flexWrap: 'wrap' }}>
        <ActionButton theme={theme} label="Previous" accessibilityName="Previous page" disabled={page === 1} onPress={() => setPage(page - 1)} />
        <Text style={text}>Page {page}</Text>
        <ActionButton theme={theme} label="Next" accessibilityName="Next page" disabled={!data.hasNextPage || page >= 10} onPress={() => setPage(page + 1)} />
      </View>
    </>}
  </Section>;
}

function updatedAge(updatedAt: string, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(updatedAt)) / 60000));
  if (!Number.isFinite(minutes)) return 'unknown';
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
}
