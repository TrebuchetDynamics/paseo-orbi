import { SessionButton } from './session-sheet';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { issuesCommand, jobsList } from '../shared/jobs';
import { Text, View } from 'react-native';
import { useRpc, type PluginClientContext, type PluginScreenProps } from '@getpaseo/plugin/client';
import { issuesGet, issuesAnswer, type AnswerRequest, type StopQuestion, issuesExplain, issuesRelabel, type RelabelAction, type Explanation, type IssueDetail as Detail } from '../shared/issues';
import { runsRead, type RunDetails } from '../shared/runs';
import { ActionButton } from './action-button';
import { ticketText, jobText, answerText, controlWarning, relabelMessage, relabelText, explainReasonText, failureGuidance, attemptReasonText, questionClassText, stageText } from '../shared/copy';
import { waitGuidance } from '../shared/blockers';
import { claimOf, ObservationView, sessionWriterGuidance, useObservationQuery, type Reach } from './observation';
import { GitHubEvidenceLink } from './github-evidence-link';
import { LabeledInput, Disclosure, Section, StatusBadge } from './ui';
import { formatLocalTime } from './time';

type Props = Reach & { issue: number; runId?: string; deploymentLabel: string; deploymentId: string; repo: string;
  hostId: string; hostLabel: string; navigation?: PluginScreenProps['navigation']; theme: PluginScreenProps['theme']; openScreen: PluginClientContext['openScreen'] };

function useRun(props: Props, runId?: string | null) {
  const read = useRpc(runsRead);
  return useObservationQuery<RunDetails>({ ...props, connected: props.connected && !!runId, poll: false,
    selector: `runs.read:${props.repo}:${props.issue}:${runId}`,
    read: () => read({ deploymentId: props.deploymentId, issue: props.issue, runId: runId! }) });
}

const resumeText = {
  running: 'Orbi is working on this issue.', waiting: 'Orbi is waiting to resume.', resumable: 'Orbi can resume this run.',
  not_resumable: 'Orbi cannot resume this run.', to_dispatch_blocked: 'Dispatch is blocked.',
};
function StatusSentence({ data, theme, deploymentId, openScreen }: Props & { data: Explanation }) {
  const reasons = (data.claim ?? data.resume)?.reasons;
  const blocked = reasons?.find(reason => 'issues' in reason);
  const reason = reasons?.[0];
  const text = { color: theme.colors.foreground };
  if (blocked?.issues.length) return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
    <Text style={text}>Waiting for</Text>
    {blocked.issues.map(number => <Text key={number} accessibilityRole="link" accessibilityLabel={`#${number}`}
      style={{ ...text, textDecorationLine: 'underline' }} onPress={() => openScreen({ screenId: 'issues', params: { deploymentId, issue: String(number) } })}>#{number}</Text>)}
  </View>;
  return <Text style={text}>{reason ? explainReasonText(reason) : data.resume ? resumeText[data.resume.state]
    : data.claim?.claimable ? 'Orbi can pick up this issue.' : 'Orbi cannot pick up this issue.'}</Text>;
}

type AnswerControls = Pick<Props, 'deploymentId' | 'issue' | 'theme'> & { enabled: boolean; refresh: () => Promise<unknown> };
function TicketAction({ deploymentId, issue, hostId, theme, enabled, refresh, ticket }: AnswerControls & {
  hostId: string; ticket?: Detail['ticket'];
}) {
  const command = useRpc(issuesCommand), list = useRpc(jobsList);
  const [sending, setSending] = useState(false);
  const [jobId, setJobId] = useState<string>();
  const [notice, setNotice] = useState('');
  const job = useQuery({
    queryKey: ['paseo-orbi', hostId, deploymentId, 'ticket', issue, jobId], enabled: !!jobId, retry: false,
    queryFn: async () => (await list({ deploymentId })).find(j => j.id === jobId && j.action === 'ticket' && j.issue === issue) ?? null,
    refetchInterval: ({ state }) => state.data?.state === 'running' && !state.error ? 2000 : false,
  });
  useEffect(() => {
    if (!jobId || (!job.isError && (!job.isSuccess || job.data?.state === 'running'))) return;
    setNotice(job.isError || !job.data ? ticketText.unavailable : jobText(job.data));
    setJobId(undefined);
    void refresh();
  }, [jobId, job.data, job.isError, job.isSuccess, refresh]);
  async function submit() {
    if (!ticket || sending || jobId) return;
    setSending(true);
    setNotice('');
    try {
      const { commentId, updatedAt } = ticket;
      const result = await command({ deploymentId, issue, command: ticket.command, expected: { commentId, updatedAt } });
      if ('jobId' in result) setJobId(result.jobId);
      else {
        setNotice(ticketText[result.refused]);
        if (result.refused === 'stale') await refresh();
      }
    } catch { setNotice(ticketText.unavailable); }
    setSending(false);
  }
  const text = { color: theme.colors.foreground };
  const label = ticket && ticketText[ticket.command].label;
  return <>
    {ticket?.lines.map((line, i) => <Text key={i} style={text}>{line}</Text>)}
    {label && <ActionButton theme={theme} variant="primary" label={label} accessibilityName={label}
      disabled={!enabled} busy={sending || !!jobId} onPress={() => void submit()} />}
    {(sending || jobId || notice) && <Text accessibilityLiveRegion="polite" style={text}>{notice || ticketText.running}</Text>}
  </>;
}

function AnswerForm({ deploymentId, issue, theme, enabled, refresh, q, canCancel }: AnswerControls & {
  q: StopQuestion; canCancel: boolean;
}) {
  const answer = useRpc(issuesAnswer);
  const [input, setInput] = useState('');
  const [reason, setReason] = useState<string | null>(null);
  const [draft, setDraft] = useState<Pick<AnswerRequest, 'action' | 'value' | 'reason'> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'stale' | 'logged_out' | 'failed' | null>(null);
  const text = { color: theme.colors.foreground };
  const button = (label: string, onPress: () => void, disabled = false) =>
    <ActionButton theme={theme} label={label} accessibilityName={label} disabled={!enabled || busy || disabled} onPress={onPress} />;
  async function submit() {
    if (!draft || busy) return;
    setBusy(true);
    try {
      const result = await answer({ deploymentId, issue, questionId: q.id, ...draft });
      if (result.ok) await refresh();
      else setError(result.reason);
    } catch { setError('failed'); }
    setBusy(false);
    setDraft(null);
  }
  if (error === 'stale') return <Text accessibilityLiveRegion="polite" style={text}>{answerText[error]}</Text>;
  const back = button('Back', () => { setDraft(null); setReason(null); });
  if (draft) {
    const option = q.options.find(o => o.label === draft.value);
    const label = draft.action === 'cancel' ? 'Cancel delivery' : draft.reason ? `Decline: ${draft.reason}` : draft.value === true ? 'Yes' : draft.value;
    return <>
      <Text style={text}>Post this answer? {label}</Text>
      {option?.consequence && <Text style={text}>Consequence: {option.consequence}</Text>}
      <ActionButton theme={theme} label="Confirm answer" accessibilityName="Confirm answer" variant={draft.action === 'cancel' ? 'danger' : 'primary'}
        busy={busy} disabled={!enabled} onPress={() => void submit()} />
      {back}
    </>;
  }
  return <>
    {!!error && <Text accessibilityLiveRegion="polite" style={text}>{answerText[error]}</Text>}
    {reason !== null ? <>
      <LabeledInput theme={theme} label="Reason" value={reason} onChangeText={setReason} maxLength={2000} multiline />
      {button('Send', () => setDraft({ action: 'decline', reason: reason.trim() }), !reason.trim())}
      {back}
    </> : <>
      {q.options.map(option => <ActionButton key={option.label} theme={theme} accessibilityName={option.label} disabled={!enabled}
        onPress={() => setDraft({ action: 'accept', value: option.label })}>
        <View style={{ flexShrink: 1, paddingVertical: 6 }}>
          <Text style={{ ...text, fontWeight: '600' }}>{option.label}{option.recommended ? ' · Recommended' : ''}</Text>
          <Text style={text}>{option.description}</Text>
          {option.consequence && <Text style={text}>Consequence: {option.consequence}</Text>}
        </View>
      </ActionButton>)}
      {q.kind === 'text' && <>
        <LabeledInput theme={theme} label="Answer" value={input} onChangeText={setInput} maxLength={2000} multiline />
        {button('Send', () => setDraft({ action: 'accept', value: input.trim() }), !input.trim())}
      </>}
      {q.kind === 'confirm' && <>
        {button('Yes', () => setDraft({ action: 'accept', value: true }))}
        {button('No', () => setReason(''))}
      </>}
      {button('Decline…', () => setReason(''))}
      {canCancel && button('Cancel delivery', () => setDraft({ action: 'cancel', value: true }))}
    </>}
  </>;
}

function NeedsYou({ data, theme, repo, hostId, ...controls }: Props & AnswerControls & { data: Detail }) {
  const { state } = data.issue;
  if (!data.reports.complete || state === 'Closed' || state === 'Merged') return null;
  const { question, questionUrl, answer, failure, baseCi } = data.reports;
  const text = { color: theme.colors.foreground };
  const heading = <Text accessibilityRole="header" style={{ ...text, fontWeight: '600' }}>Needs you</Text>;
  if (question.status === 'available') {
    const q = question.data;
    if (answer.status === 'available') return data.answerPending && answer.data.q === q.id
      ? <Text accessibilityLiveRegion="polite" style={text}>{answerText.pending}</Text> : null;
    return <View style={{ gap: 6 }}>
      {heading}
      <Text style={text}>{q.decision_class === 'authority' ? 'Needs your decision' : questionClassText(q.decision_class)}</Text>
      <Text style={text}>{q.summary}</Text>
      {q.question !== q.summary && <Text style={text}>{q.question}</Text>}
      {answer.status === 'missing' && <AnswerForm key={`${hostId}:${controls.deploymentId}:${repo}:${controls.issue}:${q.id}:${data.canCancel}`}
        {...controls} theme={theme} q={q} canCancel={data.canCancel} />}
      <GitHubEvidenceLink repo={repo} kind="issues" number={data.issue.number} url={data.issue.url} questionUrl={questionUrl} label="Answer on GitHub" theme={theme} />
    </View>;
  }
  // A retained failure can outlive the stop (for example during automatic review).
  if (state !== 'Blocked' && state !== 'Needs detail') return null;
  if (failure.status !== 'available' || (failure.data.reason_code === 'base_ci_red' && baseCi.status === 'available'
    && (baseCi.data.state === 'waiting' || baseCi.data.state === 'resuming'))) return null;
  return <View style={{ gap: 4 }}>{heading}<Text style={text}>{failureGuidance(failure)}</Text></View>;
}

function Activity({ data: { summary, events }, theme }: { data: RunDetails; theme: Props['theme'] }) {
  const text = { color: theme.colors.foreground };
  return <View style={{ gap: 4 }}>
    <Text style={text}>Run {summary.runId}</Text>
    {summary.observations.map((entry, index) => <Text key={index} style={text}>Session {entry.session_id ?? 'unknown'} · {entry.at ? formatLocalTime(entry.at) : 'time unknown'} · {entry.kind ?? 'activity unknown'}{entry.target && ` · ${entry.target}`}</Text>)}
    {!summary.sessions.length && !summary.observations.length && <Text style={text}>Activity unavailable — no attributed session evidence. {sessionWriterGuidance}</Text>}
    {summary.sessions.map((session, index) => <Text key={index} style={text}>Session {session.sessionId ?? 'identity unavailable'}: {session.state}; activity {session.at ? formatLocalTime(session.at) : 'unknown'} {session.kind ?? 'unknown'}</Text>)}
    {!events.length && <Text style={text}>No matching events in the observed journal entries.</Text>}
    {events.map((event, index) => <Text key={index} style={text}>{formatLocalTime(event.at)} · {event.event === 'run_start' ? 'Run started' : 'Run ended'}</Text>)}
  </View>;
}

function Diagnostics({ data, theme }: { data: Detail; theme: Props['theme'] }) {
  const text = { color: theme.colors.foreground };
  return <Disclosure theme={theme} label="Diagnostics">
    <Text style={text}>{data.issue.badge ?? 'No lifecycle label'} ({data.issue.provenance})</Text>
    <Text style={text}>Merge evidence: {data.mergeEvidence}. Receipts and labels alone do not verify a merge.</Text>
    <Text style={text}>Dependencies: {!data.dependencies.complete ? 'unknown / incomplete or unavailable' : data.dependencies.records.some(r => r.githubState === 'open') ? 'blocked by open issues' : 'no open blockers observed'}</Text>
    {data.dependencies.records.map(dependency => <Text key={dependency.number} style={text}>#{dependency.number} {dependency.title} ({dependency.githubState})</Text>)}
    {data.reports.attribution && <Text style={text}>Run attribution: {data.reports.attribution.repo}#{data.reports.attribution.issue}, comment {data.reports.attribution.commentId}, updated {formatLocalTime(data.reports.attribution.updatedAt)}</Text>}
    <Text style={text}>Progress: {data.reports.progress.status}{data.reports.progress.status === 'available' ? `; reported stage: ${data.reports.progress.data.step ?? 'unknown'} (not live execution; GitHub facts take precedence)` : ''}</Text>
    <Text style={text}>Failure: {data.reports.failure.status}{data.reports.failure.status === 'available' ? `; ${data.reports.failure.data.reason_code}; action: ${data.reports.failure.data.action_code}` : ''}</Text>
    <Text style={text}>Scene: {data.reports.scene.status}; Base CI: {data.reports.baseCi.status}; Receipt: {data.reports.mergedReceipt.status}</Text>
    {data.reports.scene.status === 'available' && <Text style={text}>Scene review_round: {data.reports.scene.data.review_round}</Text>}
    {data.reports.baseCi.status === 'available' && <Text style={text}>Base CI: {data.reports.baseCi.data.state}; PR #{data.reports.baseCi.data.pr}</Text>}
    {data.reports.baseCi.status === 'available' && <Text style={text}>{waitGuidance(data.reports.baseCi.data.state)}</Text>}
    {data.reports.mergedReceipt.status === 'available' && <Text style={text}>Reported receipt: merge_commit {data.reports.mergedReceipt.data.merge_commit}; review_rounds {data.reports.mergedReceipt.data.review_rounds}; commits {data.reports.mergedReceipt.data.commits}; external_commits {data.reports.mergedReceipt.data.external_commits}; run_id {data.reports.mergedReceipt.data.run_id}</Text>}
    <Text style={text}>PR identity: {data.reports.prIdentity.status}{data.reports.prIdentity.status === 'available' ? `; ${data.reports.prIdentity.url} (${data.reports.prIdentity.source})` : ''}</Text>
    {(['progress', 'failure', 'question', 'answer', 'scene', 'baseCi', 'mergedReceipt'] as const).map(key => {
      const attr = data.reports[key].attribution;
      return attr ? <Text key={key} style={text}>{key}: {attr.repo}#{attr.issue}, comment {attr.commentId}, updated {formatLocalTime(attr.updatedAt)}</Text> : null;
    })}
  </Disclosure>;
}

export function IssueActions({ deploymentId, issue, theme, actions, enabled, refresh }: Pick<Props, 'deploymentId' | 'issue' | 'theme'> & {
  actions: RelabelAction[]; enabled: boolean; refresh: () => Promise<unknown>;
}) {
  const relabel = useRpc(issuesRelabel);
  const [confirm, setConfirm] = useState<'stop' | 'close' | null>(null);
  const [pending, setPending] = useState<RelabelAction | null>(null);
  const [message, setMessage] = useState('');
  async function change(action: RelabelAction) {
    setConfirm(null);
    setPending(action);
    setMessage('');
    try {
      const result = await relabel({ deploymentId, issue, action });
      setMessage(relabelMessage(action, result));
    } catch { setMessage(relabelMessage(action, { ok: false, reason: 'failed' })); }
    await refresh();
    setPending(null);
  }
  if (confirm && actions.includes(confirm)) return <>
    <Text style={{ color: theme.colors.foreground }}>{confirm === 'stop' ? controlWarning.stop : controlWarning.close(issue)}</Text>
    <ActionButton theme={theme} label="Confirm" accessibilityName="Confirm" variant="danger" disabled={!enabled} onPress={() => void change(confirm)} />
    <ActionButton theme={theme} label="Back" accessibilityName="Back" onPress={() => setConfirm(null)} />
  </>;
  return <>
    {actions.map(action => <ActionButton key={action} theme={theme} label={relabelText[action].label} accessibilityName={relabelText[action].label}
      disabled={!enabled || !!pending} busy={pending === action}
      onPress={() => action === 'stop' || action === 'close' ? setConfirm(action) : void change(action)} />)}
    {!!message && <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground }}>{message}</Text>}
  </>;
}

export function IssueDetail(props: Props) {
  const { theme, repo, issue, deploymentId, runId } = props;
  const input = { deploymentId, issue };
  const get = useRpc(issuesGet), explain = useRpc(issuesExplain);
  const manual = useRef(false);
  const detail = useObservationQuery<Detail>({ ...props, poll: false, selector: `issues.get:${repo}:${issue}`, read: () => get(input) });
  const explanation = useObservationQuery<Explanation>({ ...props, poll: false, selector: `issues.explain:${repo}:${issue}`,
    read: () => explain({ ...input, ...(manual.current && { manualRefresh: true }) }) });
  const data = detail.observation?.data;
  const reports = data?.reports;
  const selected = reports?.complete ? reports.selectedRunId : null;
  // A historical deep link changes activity, never the checks for the current PR.
  const current = useRun(props, selected);
  const historical = useRun(props, runId !== selected ? runId : null);
  const activity = runId && runId !== selected ? historical : current;
  const refresh = () => {
    manual.current = true;
    void explanation.refresh();
    void detail.refresh();
    if (selected) void current.refresh();
    if (activity !== current) void activity.refresh();
  };
  const text = { color: theme.colors.foreground };
  const heading = (title: string) => <Text accessibilityRole="header" style={{ ...text, fontWeight: '600' }}>{title}</Text>;
  const progress = reports?.progress.status === 'available' ? reports.progress.data : null;
  const pr = reports?.prIdentity;
  const rounds = reports?.mergedReceipt.status === 'available' ? reports.mergedReceipt.data.review_rounds
    : reports?.scene.status === 'available' ? reports.scene.data.review_round : null;
  const attempts = explanation.observation?.data?.attempts;
  const busy = detail.refreshing || explanation.refreshing || current.refreshing || activity.refreshing;
  return <Section title={`Issue #${issue}`} theme={theme} claim={claimOf(detail.observation, props)} observedAt={detail.observation?.observedAt ?? null}
    refreshName="Refresh selected issue" refreshing={busy} refreshDisabled={!detail.canRefresh || busy} onRefresh={refresh}>
    <Text style={{ color: theme.colors.foregroundMuted }}>{props.deploymentLabel} ({repo})</Text>
    <SessionButton {...props} />
    {heading('Status')}
    <ObservationView {...props} {...detail}>{({ issue }) => <>
      <Text style={text}>{issue.title}</Text>
      <StatusBadge theme={theme} tone="muted" text={issue.provenance === 'reported' ? `${issue.state} (reported)` : issue.state} />
      <GitHubEvidenceLink repo={repo} kind="issues" number={issue.number} url={issue.url} theme={theme} />
    </>}</ObservationView>
    <ObservationView {...props} {...explanation}>{value => <StatusSentence {...props} data={value} />}</ObservationView>
    <IssueActions key={`${props.hostId}:${deploymentId}:${repo}:${issue}`} {...props} actions={data?.actions ?? []} enabled={detail.canRefresh && !explanation.refreshing}
      refresh={() => Promise.all([detail.refresh(), explanation.refresh()])} />
    <TicketAction key={`ticket:${props.hostId}:${deploymentId}:${repo}:${issue}`} {...props} ticket={data?.ticket}
      enabled={detail.canRefresh} refresh={() => Promise.all([detail.refresh(), explanation.refresh()])} />
    {data && <NeedsYou {...props} data={data} enabled={detail.canRefresh} refresh={detail.refresh} />}
    {heading('Progress')}
    <Text style={text}>{progress ? stageText(progress.step) : 'Progress unavailable'}</Text>
    {progress?.activity && <Text style={text}>Last activity: {progress.activity.kind} · {progress.activity.at ? formatLocalTime(progress.activity.at) : 'time unknown'}</Text>}
    {reports && <Text style={text}>Reported run: {reports.selectedRunId ?? 'unknown'}; reports {reports.complete ? 'complete' : 'incomplete — current run not established; retained evidence may be stale'}</Text>}
    {heading('Pull request')}
    {pr?.status === 'available' ? <>
      <Text style={text}>PR #{pr.number} · Review rounds: {rounds ?? 'unknown'}</Text>
      <GitHubEvidenceLink key={pr.number} repo={repo} kind="pull" number={pr.number} url={pr.url} theme={theme} />
    </> : <Text style={text}>PR identity: {pr?.status ?? 'unavailable'}</Text>}
    {selected && <ObservationView {...props} {...current}>{run => <Text style={text}>Head checks: {run.pr && pr?.status === 'available' && run.pr.number === pr.number ? run.pr.checksState.replaceAll('_', ' ') : 'unavailable'}</Text>}</ObservationView>}
    {heading('Attempts')}
    {!attempts?.length && <Text style={text}>{attempts ? 'No recorded attempts' : 'Attempts unavailable'}</Text>}
    {attempts?.toReversed().map((attempt, index) => <View key={index}>
      <Text style={text}>{attempt.by ?? 'unknown'} · run {attempt.run_id ?? 'unknown'} · {attempt.ended ?? 'end not recorded'} · review rounds: {attempt.review_rounds ?? 'unknown'}</Text>
      {attempt.started_at && <Text style={text}>{formatLocalTime(attempt.started_at)}</Text>}
      {attempt.reason_code && <Text style={text}>{attemptReasonText(attempt.reason_code)}</Text>}
      {attempt.pr_url && <GitHubEvidenceLink repo={repo} kind="pull" number={Number(attempt.pr_url.split('/').at(-1))}
        label={`Open PR #${attempt.pr_url.split('/').at(-1)} on GitHub`} url={attempt.pr_url} theme={theme} />}
    </View>)}
    <Disclosure theme={theme} label="Run activity" initiallyExpanded={!!runId}>
      {runId || selected ? <ObservationView {...props} {...activity}>{run => <Activity data={run} theme={theme} />}</ObservationView>
        : <Text style={text}>No run selected.</Text>}
    </Disclosure>
    {data && <Diagnostics data={data} theme={theme} />}
  </Section>;
}
