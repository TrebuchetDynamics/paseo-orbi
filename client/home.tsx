import { useRpc, type PluginClientContext, type PluginScreenProps } from '@getpaseo/plugin/client';
import { Fragment, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Text, View, type ScrollView } from 'react-native';
import { answerText, failureText, labelText, problemText } from '../shared/copy';
import { issuesAnswer } from '../shared/issues';
import { homeOverview, type Overview } from '../shared/overview';
import { ActionButton } from './action-button';
import { claimOf, useObservationQuery, type Reach } from './observation';
import { ListRow, relativeTime, SectionHeader } from './ui';

type Theme = PluginScreenProps['theme'];
type Stop = Overview['needsYou'][number];
type Section = keyof Overview['sections'];
const title = (issue: { number: number; title: string }) => `#${issue.number} ${issue.title}`;
const needsLabel = (count: number) => `${count} ${count === 1 ? 'needs' : 'need'} you`;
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

// Each section can fail independently. Keep the latest repository membership,
// carrying forward only the counts owned by readers that failed this time.
function retain(previous: Overview | null | undefined, next: Overview): Overview {
  if (!previous) return next;
  const failed = (key: Section) => next.sections[key].state === 'unavailable';
  const ids = new Set(next.repos.map(repo => repo.deploymentId));
  const present = (row: { deploymentId: string }) => ids.has(row.deploymentId);
  return { ...next,
    needsYou: failed('needsYou') ? previous.needsYou.filter(present) : next.needsYou,
    running: failed('running') ? previous.running.filter(present) : next.running,
    merged: failed('merged') ? previous.merged.filter(present) : next.merged,
    repos: next.repos.map(repo => {
      const old = previous.repos.find(item => item.deploymentId === repo.deploymentId);
      return old ? { ...repo, needsYou: failed('needsYou') ? old.needsYou : repo.needsYou,
        running: failed('running') ? old.running : repo.running, queued: failed('queued') ? old.queued : repo.queued } : repo;
    }),
  };
}

export function Home({ theme, hostId, scroll, hostBusy, refreshHost, openScreen, ...reach }: Reach & {
  theme: Theme; hostId: string; scroll: RefObject<ScrollView | null>;
  hostBusy: boolean; refreshHost: () => Promise<void>; openScreen: PluginClientContext['openScreen'];
}) {
  const read = useRpc(homeOverview);
  const manual = useRef(false);
  const top = useRef(0);
  const offsets = useRef<Partial<Record<Section, number>>>({});
  const [more, setMore] = useState(false);
  const query = useObservationQuery<Overview>({ hostId, ...reach, deploymentId: 'host', selector: 'home.overview', read: async previous => {
    const input = manual.current ? { manualRefresh: true } : {};
    manual.current = false;
    const data = retain(previous, await read(input));
    const now = new Date().toISOString();
    return { state: 'available', observedAt: now, lastSuccessfulAt: now, data, problems: [] };
  } });
  const refresh = () => {
    manual.current = true;
    void query.refresh();
    void refreshHost();
  };
  const observation = query.observation;
  const claim = claimOf(observation, reach);
  const data = observation?.data;
  const { needsYou = [], running = [], merged = [], repos = [] } = data ?? {};
  const text = { color: theme.colors.foreground };
  const open = (deploymentId: string, issue?: number) => () => openScreen({ screenId: 'issues', params: { deploymentId, ...(issue && { issue: String(issue) }) } });
  const retry = { onPress: refresh, disabled: !query.canRefresh || hostBusy, busy: query.refreshing || hostBusy };
  const unavailable = (key: Section) => !data || claim.stale || !claim.reach || data.sections[key].state === 'unavailable';
  const complete = (key: Section) => !unavailable(key) && data?.sections[key].state === 'available';
  const countsComplete = complete('needsYou') && complete('running') && complete('queued');
  const section = (key: Section, heading: string, count: number, children: ReactNode) => {
    const status = data?.sections[key];
    const failed = unavailable(key);
    const partial = status?.state === 'partial';
    const problems = observation?.problems.length ? observation.problems : status?.problems;
    let detail;
    if (claim.reading) detail = 'Loading';
    else if (failed) detail = count ? 'Stale' : 'Unavailable';
    else if (partial) detail = 'Partial';
    else if (key === 'queued' && !countsComplete) detail = 'Counts incomplete';
    return <View onLayout={event => { offsets.current[key] = event.nativeEvent.layout.y; }}>
      <SectionHeader theme={theme} title={heading} count={failed ? undefined : count}
        status={detail}
        action={observation && (failed || partial) ? { label: 'Retry', ...retry } : undefined} />
      {problems?.map((problem, i) => <Text key={i} accessibilityRole="alert" style={text}>{problemText(problem)}</Text>)}
      {children}
    </View>;
  };
  const summary = [
    ['needsYou', unavailable('needsYou') ? 'Needs you' : needsLabel(needsYou.length)],
    ['running', unavailable('running') ? 'Running' : `${running.length} running`],
    ['queued', `${repos.length} ${repos.length === 1 ? 'repository' : 'repositories'}`],
  ] as const;
  return <View testID="orbi-home" style={{ gap: 16 }} onLayout={event => { top.current = event.nativeEvent.layout.y; }}>
    <View style={actions}>
      {data && summary.map(([key, label], i) => <Fragment key={key}>
        {i > 0 && <Text style={text}>·</Text>}
        <ActionButton theme={theme} variant="quiet" label={label} accessibilityName={label} style={{ paddingHorizontal: 0 }}
          onPress={() => scroll.current?.scrollTo({ y: top.current + (offsets.current[key] ?? 0), animated: true })} />
      </Fragment>)}
      <ActionButton theme={theme} variant="quiet" label="Refresh" accessibilityName="Refresh" style={{ paddingHorizontal: 0, marginLeft: 'auto' }} {...retry} />
    </View>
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
    {section('running', 'Running now', running.length, <>
      {running.map(({ deploymentId, repoLabel, slot, issue }) => {
        const meta = `${repoLabel} · slot ${slot}`;
        return <ListRow key={`${deploymentId}:${slot}`} theme={theme} tone="running" title={issue ? title(issue) : `${meta} · working`}
          meta={issue && meta} onPress={open(deploymentId, issue?.number)} />;
      })}
      {!running.length && complete('running') && <Text style={text}>Nothing running.</Text>}
    </>)}
    {section('merged', 'Recently merged', merged.length, <>
      {merged.slice(0, more ? 10 : 5).map(row => <ListRow key={`${row.deploymentId}:${row.number}`} theme={theme} tone="ok" title={title(row)}
        meta={`${row.repoLabel} · merged ${relativeTime(row.closedAt) ?? 'just now'}`} onPress={open(row.deploymentId, row.number)} />)}
      {!more && merged.length > 5 && <ActionButton theme={theme} variant="quiet" label="Show more" accessibilityName="Show more" onPress={() => setMore(true)} />}
    </>)}
    {section('queued', 'Repositories', repos.length, repos.map(repo => {
      const meta = [repo.needsYou && needsLabel(repo.needsYou), repo.running && `${repo.running} running`, repo.queued && `${repo.queued} queued`].filter(Boolean).join(' · ');
      return <ListRow key={repo.deploymentId} theme={theme} tone={repo.needsYou ? 'attention' : repo.running ? 'running' : 'muted'} title={repo.label}
        meta={meta || (countsComplete ? 'Idle' : 'Activity unknown')} onPress={open(repo.deploymentId)} />;
    }))}
  </View>;
}
