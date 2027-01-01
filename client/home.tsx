import { useRpc, type PluginClientContext, type PluginScreenProps } from '@getpaseo/plugin/client';
import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { problemText } from '../shared/copy';
import { homeOverview, type Overview } from '../shared/overview';
import { ActionButton } from './action-button';
import { claimOf, useObservationQuery, type Reach } from './observation';
import { Disclosure, ListRow, relativeTime, SectionHeader } from './ui';

type Theme = PluginScreenProps['theme'];
type Section = keyof Overview['sections'];
const title = (issue: { number: number; title: string }) => `#${issue.number} ${issue.title}`;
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
  // A pre-write poll cannot satisfy the manual read after a retry or answer.
  return { ...query, claim, data, unavailable, complete, refresh: () => { manual.current = true; void query.refresh(true); } };
}

type Query = ReturnType<typeof useOverview>;

export function OverviewHeader({ theme, query, section, title, count = query.data?.[section].length }: {
  theme: Theme; query: Query; section: 'merged' | 'needsYou'; title: string; count?: number;
}) {
  const { claim, observation, data, unavailable } = query;
  const status = data?.sections[section];
  const failed = unavailable(section);
  const partial = status?.state === 'partial';
  const problems = observation?.problems.length ? observation.problems : status?.problems;
  let detail;
  if (claim.reading) detail = 'Loading';
  else if (failed) detail = count ? 'Stale' : 'Unavailable';
  else if (partial) detail = 'Partial';
  const label = failed || partial ? 'Retry' : 'Refresh';
  return <>
    <SectionHeader theme={theme} title={title} count={failed ? undefined : count} status={detail}
      action={observation && (failed || partial || section === 'needsYou')
        ? { label, onPress: query.refresh, disabled: !query.canRefresh, busy: query.refreshing } : undefined} />
    {problems?.map((problem, i) => <Text key={i} accessibilityRole="alert" style={{ color: theme.colors.foreground }}>{problemText(problem)}</Text>)}
  </>;
}

export function RecentMerges({ theme, openScreen, query }: {
  theme: Theme; openScreen: PluginClientContext['openScreen']; query: Query;
}) {
  const [more, setMore] = useState(false);
  const merged = query.data?.merged ?? [];
  return <Disclosure theme={theme} label="Recently merged">
    <OverviewHeader theme={theme} query={query} section="merged" title="Recently merged" />
    {merged.slice(0, more ? 10 : 5).map(row => <ListRow key={`${row.deploymentId}:${row.number}`} theme={theme} tone="ok" title={title(row)}
      meta={`${row.repoLabel} · merged ${relativeTime(row.closedAt) ?? 'just now'}`}
      onPress={() => openScreen({ screenId: 'issues', params: { deploymentId: row.deploymentId, issue: String(row.number) } })} />)}
    {!more && merged.length > 5 && <ActionButton theme={theme} variant="quiet" label="Show more" accessibilityName="Show more" onPress={() => setMore(true)} />}
  </Disclosure>;
}
