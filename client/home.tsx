import { useRpc, type PluginClientContext, type PluginScreenProps } from '@getpaseo/plugin/client';
import { useRef, useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { answerText, failureText, labelText, problemText } from '../shared/copy';
import { issuesAnswer } from '../shared/issues';
import { homeOverview, type Overview } from '../shared/overview';
import { ActionButton } from './action-button';
import { claimOf, useObservationQuery, type Reach } from './observation';
import { Disclosure, ListRow, relativeTime, SectionHeader } from './ui';

type Theme = PluginScreenProps['theme'];
type Stop = Overview['needsYou'][number];
type Section = keyof Overview['sections'];
const title = (issue: { number: number; title: string }) => `#${issue.number} ${issue.title}`;
const actions = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 } as const;

function Answer({ row, theme, enabled, open, refresh }: {
  row: Stop; theme: Theme; enabled: boolean; open: () => void; refresh: () => void;
}) {
  const answer = useRpc(issuesAnswer);
  const [choice, setChoice] = useState<string>();
  const [state, setState] = useState<'busy' | 'answered' | 'stale' | 'failed' | 'logged_out'>();
  const text = { color: theme.colors.foreground };
  const q = row.reason.question;
  if (row.answered || state === 'answered') return <Text style={text}>Answered — Orbi acts at its next check</Text>;
  if (!q) return null;
  if (q.kind !== 'choice' || !q.options.length || q.options.length > 3) {
    return <ActionButton theme={theme} label="Answer…" accessibilityName="Answer…" onPress={open} />;
  }
  const selected = q.options.find(option => option.label === choice);
  const busy = state === 'busy';
  async function submit() {
    if (!q || !selected || busy || !enabled) return;
    setState('busy');
    try {
      const result = await answer({ deploymentId: row.deploymentId, issue: row.number, questionId: q.id, action: 'accept', value: selected.label });
      setState(result.ok ? 'answered' : result.reason);
      if (result.ok) refresh();
    } catch { setState('failed'); }
    setChoice(undefined);
  }
  if (selected) return <>
    <Text style={text}>Post this answer? {selected.label}</Text>
    <Text style={text}>{selected.consequence || selected.description}</Text>
    <View style={actions}>
      <ActionButton theme={theme} label="Confirm answer" accessibilityName="Confirm answer" variant="primary" busy={busy} disabled={!enabled} onPress={() => void submit()} />
      <ActionButton theme={theme} label="Back" accessibilityName="Back" disabled={busy} onPress={() => setChoice(undefined)} />
    </View>
  </>;
  return <View style={actions}>
    {state && state !== 'busy' && <Text accessibilityRole="alert" style={text}>{answerText[state]}</Text>}
    {state !== 'stale' && q.options.map(option => <ActionButton key={option.label} theme={theme} label={option.label} accessibilityName={option.label}
      variant={option.recommended ? 'primary' : 'secondary'} disabled={!enabled} onPress={() => setChoice(option.label)} />)}
  </View>;
}

// Keep decision and merge rows through a failed section read, never its counts.
export function useOverview(hostId: string, reach: Reach) {
  const read = useRpc(homeOverview);
  const manual = useRef(false);
  const query = useObservationQuery<Overview>({ hostId, ...reach, deploymentId: 'host', selector: 'home.overview', read: async previous => {
    const input = manual.current ? { manualRefresh: true } : {};
    manual.current = false;
    let data = await read(input);
    if (previous) {
      data = { ...data };
      const ids = new Set(data.repos.map(repo => repo.deploymentId));
      const present = (row: { deploymentId: string }) => ids.has(row.deploymentId);
      if (data.sections.needsYou.state === 'unavailable') data.needsYou = previous.needsYou.filter(present);
      if (data.sections.merged.state === 'unavailable') data.merged = previous.merged.filter(present);
    }
    const now = new Date().toISOString();
    return { state: 'available', observedAt: now, lastSuccessfulAt: now, data, problems: [] };
  } });
  const observation = query.observation;
  const claim = claimOf(observation, reach);
  const data = observation?.data;
  const unavailable = (key: Section) => !data || claim.stale || !claim.reach || data.sections[key].state === 'unavailable';
  const complete = (key: Section) => !unavailable(key) && data?.sections[key].state === 'available';
  return { ...query, claim, data, unavailable, complete, refresh: () => { manual.current = true; void query.refresh(); } };
}

export function Decisions({ theme, openScreen, query }: {
  theme: Theme; openScreen: PluginClientContext['openScreen']; query: ReturnType<typeof useOverview>;
}) {
  const [more, setMore] = useState(false);
  const { claim, observation, data, complete, unavailable } = query;
  const { needsYou = [], merged = [] } = data ?? {};
  const text = { color: theme.colors.foreground };
  const open = (deploymentId: string, issue: number) => () => openScreen({ screenId: 'issues', params: { deploymentId, issue: String(issue) } });
  const retry = { onPress: query.refresh, disabled: !query.canRefresh, busy: query.refreshing };
  const section = (key: Section, heading: string, count: number, children: ReactNode) => {
    const status = data?.sections[key];
    const failed = unavailable(key);
    const partial = status?.state === 'partial';
    const problems = observation?.problems.length ? observation.problems : status?.problems;
    let detail;
    if (claim.reading) detail = 'Loading';
    else if (failed) detail = count ? 'Stale' : 'Unavailable';
    else if (partial) detail = 'Partial';
    return <View>
      <SectionHeader theme={theme} title={heading} count={failed ? undefined : count}
        status={detail}
        action={observation && (failed || partial) ? { label: 'Retry', ...retry } : undefined} />
      {problems?.map((problem, i) => <Text key={i} accessibilityRole="alert" style={text}>{problemText(problem)}</Text>)}
      {children}
    </View>;
  };
  return <>
    {section('needsYou', 'Needs you', needsYou.length, <>
      {needsYou.map(row => {
        const { question, failure, labelRole } = row.reason;
        const reason = question?.summary || (failure ? failureText(failure.reason_code) : labelText(labelRole));
        const onPress = open(row.deploymentId, row.number);
        return <View key={`${row.deploymentId}:${row.number}`}>
          <ListRow theme={theme} tone="attention" title={title(row)} meta={`${row.repoLabel} · ${reason}`} onPress={onPress} />
          <Answer key={question?.id} theme={theme} row={row} enabled={!unavailable('needsYou')}
            open={onPress} refresh={query.refresh} />
        </View>;
      })}
      {!needsYou.length && complete('needsYou') && <Text style={text}>Nothing needs you.</Text>}
    </>)}
    <Disclosure theme={theme} label="Recently merged">
      {section('merged', 'Recently merged', merged.length, <>
        {merged.slice(0, more ? 10 : 5).map(row => <ListRow key={`${row.deploymentId}:${row.number}`} theme={theme} tone="ok" title={title(row)}
          meta={`${row.repoLabel} · merged ${relativeTime(row.closedAt) ?? 'just now'}`} onPress={open(row.deploymentId, row.number)} />)}
        {!more && merged.length > 5 && <ActionButton theme={theme} variant="quiet" label="Show more" accessibilityName="Show more" onPress={() => setMore(true)} />}
      </>)}
    </Disclosure>
  </>;
}
