import { useEffect, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { useRpc, type PluginHostProps, type PluginScreenParams } from '@getpaseo/plugin/client';
import { runsList, runsRead, type RunSummary, type RunDetails } from '../shared/runs';
import { ObservationView, sessionWriterGuidance, useObservationQuery } from './observation';
import { formatLocalTime } from './time';

type Props = { deploymentId: string; repo: string; hostId: string; connected: boolean; foreground: boolean; theme: PluginHostProps['theme']; params?: PluginScreenParams };
// Params travel in the screen URL as strings. Only an exact issue/run identity pair
// is usable; runs.list stays the authority for which runs may ever be selected.
function navigate(params: PluginScreenParams | undefined): { issue: number; runId: string } | null {
  const issue = params?.issue, runId = params?.runId;
  if (!issue || !runId || !/^[1-9][0-9]*$/.test(issue) || !Number.isSafeInteger(Number(issue)) || !/^[0-9a-f]{8}$/.test(runId)) return null;
  return { issue: Number(issue), runId };
}
function Summary({ row, theme }: { row: RunSummary; theme: PluginHostProps['theme'] }) {
  const text = { color: theme.colors.foreground };
  return <View>
    <Text style={text}>{row.deploymentId} · {row.repo}#{row.issue} · run {row.runId ?? 'unknown'} ({row.membership})</Text>
    <Text style={text}>Lifecycle: {row.lifecycle ?? 'history, not active membership'}; Reported stage: {row.stage ?? 'unavailable'}</Text>
    {row.observations.map((entry, index) => <Text key={index} style={text}>Session {entry.session_id ?? 'unknown'} · {entry.at ? formatLocalTime(entry.at) : 'time unknown'} · {entry.kind ?? 'activity unknown'}{entry.target && ` · ${entry.target}`}</Text>)}
    {row.failure && <Text style={text}>Reported failure: {row.failure.reason_code}; repair: {row.failure.action_code}</Text>}
    {!row.sessions.length && !row.observations.length && <Text style={text}>Activity unavailable — no attributed session evidence. {sessionWriterGuidance}</Text>}
    {row.sessions.map((session, index) => <Text key={index} style={text}>Session {session.sessionId ?? 'identity unavailable'}: {session.state}; activity {session.at === null ? 'unknown' : formatLocalTime(session.at)} {session.kind ?? 'unknown'}</Text>)}
    {row.problems.map((p, index) => <Text key={index} style={text}>{p.source}: {p.code}</Text>)}
  </View>;
}
function Detail({ input, ...props }: Props & { input: { issue: number; runId: string } }) {
  const read = useRpc(runsRead);
  const query = useObservationQuery<RunDetails>({ ...props, poll: false, selector: `runs.read:${props.repo}:${input.issue}:${input.runId}`,
    read: () => read({ deploymentId: props.deploymentId, ...input }) });
  const text = { color: props.theme.colors.foreground };
  return <ObservationView connected={props.connected} foreground={props.foreground} {...query} theme={props.theme} repair>{data => <View>
    <Text style={text}>Detail evidence — loaded only on selection or manual Refresh. Bounded journal window; gaps/rotation may omit events.</Text>
    <Summary row={data.summary} theme={props.theme} />
    <Text style={text}>PR identity: {data.prIdentity.status}</Text>
    {data.pr ? <View>
      <Text style={text}>PR #{data.pr.number} {data.pr.url}; {data.pr.state}; merged_at: {data.pr.merged_at === null ? 'not merged' : formatLocalTime(data.pr.merged_at)}; head.sha: {data.pr.head.sha}</Text>
      <Text style={text}>Head checks: {data.pr.checksState}</Text>
      {data.pr.checks.map((check, index) => <Text key={index} style={text}>{check.name}: {check.status} / {check.conclusion ?? 'unknown'} {check.url ?? ''}</Text>)}
    </View> : <Text style={text}>PR/check evidence unavailable. No guessed PR lookup; no passed checks inferred.</Text>}
    {!data.events.length && <Text style={text}>No matching events in this bounded observation (not proof no events occurred).</Text>}
    {data.events.map((event, index) => <Text key={index} style={text}>{formatLocalTime(event.at)} {event.event} run {event.runId} issue {event.issue}</Text>)}
  </View>}</ObservationView>;
}
export function Runs(props: Props) {
  const read = useRpc(runsList);
  const navigation = navigate(props.params);
  const [issueText, setIssueText] = useState(navigation ? String(navigation.issue) : '');
  const [issue, setIssue] = useState<number | undefined>(navigation?.issue);
  const [selected, select] = useState<{ issue: number; runId: string } | null>(null);
  // A navigation request is consumed once: it selects only a run the observed
  // history actually contains and never triggers a guessed detail lookup.
  const [pending, setPending] = useState(navigation);
  const [unobserved, setUnobserved] = useState<{ issue: number; runId: string } | null>(null);
  const query = useObservationQuery<RunSummary[]>({ ...props, selector: `runs.list:${props.repo}:${issue ?? 'scope'}`, read: () => read({ deploymentId: props.deploymentId, ...(issue ? { issue } : {}) }) });
  const observed = query.observation?.data;
  useEffect(() => {
    if (!pending || !observed) return;
    const found = observed.some(row => row.issue === pending.issue && row.runId === pending.runId);
    if (!found && query.observation?.state !== 'available') return;
    setPending(null);
    if (found) select(pending);
    else setUnobserved(pending);
  }, [pending, observed, query.observation?.state]);
  const text = { color: props.theme.colors.foreground };
  const valid = /^[1-9][0-9]*$/.test(issueText) && Number.isSafeInteger(Number(issueText));
  return <View style={{ gap: 12 }}>
    <Text style={text}>Read-only observations, not proof a process is alive. Stage checks are not test results. External Pi sessions are not Paseo agents: no attachment or steering.</Text>
    <Text style={text}>Summary refresh: 30 seconds while foreground/connected. Active deliveries come from Orbi status; selected issue history is separate.</Text>
    <TextInput accessibilityLabel="Issue number for history" value={issueText} onChangeText={setIssueText} keyboardType="number-pad" style={{ ...text, borderColor: props.theme.colors.foreground, borderWidth: 1 }} />
    <Pressable accessibilityRole="button" accessibilityLabel="Inspect issue history" disabled={!valid} onPress={() => { setPending(null); select(null); setUnobserved(null); setIssue(Number(issueText)); }}><Text style={text}>Inspect issue history</Text></Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="Show active scope" onPress={() => { setPending(null); select(null); setUnobserved(null); setIssue(undefined); }}><Text style={text}>Show active scope</Text></Pressable>
    <Text style={text}>{issue ? `Issue #${issue} history — not active membership` : 'Observed active issue scope — no current/live run inferred'}</Text>
    {unobserved && <Text style={text}>{`Requested run ${unobserved.runId} is not in the observed history of issue #${unobserved.issue}; nothing is selected. Refresh after the writer records it; no lookup is guessed.`}</Text>}
    <ObservationView connected={props.connected} foreground={props.foreground} {...query} theme={props.theme} repair>{rows => <View>
      {!rows.length && <Text style={text}>No attributed runs in this observed scope.</Text>}
      {rows.map(row => row.runId === null ? <Summary key={row.issue} row={row} theme={props.theme} /> : <Pressable key={JSON.stringify([row.deploymentId, row.repo, row.issue, row.runId])} accessibilityRole="button" accessibilityLabel={`Inspect run ${row.issue} ${row.runId}`} onPress={() => { setPending(null); select({ issue: row.issue, runId: row.runId! }); setUnobserved(null); }}><Summary row={row} theme={props.theme} /></Pressable>)}
    </View>}</ObservationView>
    {selected && <Detail key={`${props.hostId}:${props.deploymentId}:${props.repo}:${selected.issue}:${selected.runId}`} {...props} input={selected} />}
  </View>;
}
