import { useEffect, useRef } from 'react';
import { Text, View } from 'react-native';
import { useRpc, type PluginScreenProps } from '@getpaseo/plugin/client';
import { issuesExplain, type Explanation } from '../shared/issues';
import { GitHubEvidenceLink } from './github-evidence-link';
import { ObservationView, useObservationQuery, type Reach } from './observation';
import { formatLocalTime } from './time';

type Props = Reach & { deploymentId: string; hostId: string; repo: string; theme: PluginScreenProps['theme'] };

// Keep this observer at screen level: moving the panel between lookup and list
// or remounting an already selected detail must not spend another GitHub read.
export function useIssueExplanation(props: Props, issue: number | null) {
  const read = useRpc(issuesExplain);
  const previous = useRef(issue);
  const manual = useRef(false);
  const query = useObservationQuery<Explanation>({ ...props, connected: props.connected && issue !== null,
    selector: `issues.explain:${props.repo}:${issue}`, poll: 'manual',
    read: () => read({ deploymentId: props.deploymentId, issue: issue!, ...(manual.current && { manualRefresh: true }) }) });
  useEffect(() => {
    if (previous.current === issue) return;
    previous.current = issue;
    manual.current = false;
    if (issue !== null) void query.refresh();
  }, [issue, query.refresh]);
  return {
    refresh: () => { manual.current = true; return query.refresh(); },
    section: <View>
      <Text style={{ color: props.theme.colors.foreground }}>Orbi pickup and delivery attempts</Text>
      {!query.observation && !query.refreshing
        ? <Text style={{ color: props.theme.colors.foreground }}>Refresh this issue to read Orbi’s explanation.</Text>
        : <ObservationView {...props} {...query} refreshLabel={null} repair>{data => <ExplanationDetails {...props} data={data} />}</ObservationView>}
    </View>,
  };
}

const labels: Record<string, string> = {
  checks_pending: 'waiting for checks', scene_human_review_wait: 'waiting for human review',
  scene_pending: 'waiting for scene recovery', scene_invalid: 'invalid scene',
  other_executor_live: 'another executor is running', repo_config_invalid: 'invalid repository configuration',
  terminally_retained: 'only a retained failed attempt remains',
};
function reasonLabel(reason: NonNullable<Explanation['claim']>['reasons'][number]) {
  const { code, ...facts } = reason;
  if ('issues' in reason) return `blocked by ${reason.issues.map(n => `#${n}`).join(', ')}`;
  const details = Object.entries(facts).map(([key, value]) =>
    `${key.replaceAll('_', ' ')}: ${Array.isArray(value) ? value.map(n => `#${n}`).join(', ') : value ?? 'none'}`);
  return [labels[code] ?? code.replaceAll('_', ' '), ...details].join(' · ');
}

function ExplanationDetails({ data: { claim, resume, attempts }, repo, theme }: Props & { data: Explanation }) {
  const text = { color: theme.colors.foreground };
  const link = (url: string | null) => url && <GitHubEvidenceLink repo={repo} kind="pull" number={Number(url.split('/').at(-1))} url={url} theme={theme} />;
  return <View style={{ gap: 4 }}>
    <Text style={text}>{claim ? (claim.claimable ? 'Claimable' : 'Not claimable') : `Resume: ${resume?.state.replaceAll('_', ' ')}`}</Text>
    {(claim ?? resume)?.reasons.map(reason => <Text key={reason.code} style={text}>{reasonLabel(reason)}</Text>)}
    {resume && <Text style={text}>{`Worktree: ${resume.keep.worktree ? 'present' : 'absent'} · PR: ${resume.keep.pr_url ?? 'none'}`}</Text>}
    {link(resume?.keep.pr_url ?? null)}
    <Text style={text}>{attempts.length ? 'Delivery attempts (oldest first)' : 'No recorded attempts'}</Text>
    {attempts.map((attempt, index) => <View key={index}>
      <Text style={text}>{`${attempt.by ?? 'unknown'} · run ${attempt.run_id ?? '—'} · started ${attempt.started_at ? formatLocalTime(attempt.started_at) : '—'}`}</Text>
      <Text style={text}>{`Ended: ${attempt.ended ?? '—'} · reason: ${attempt.reason_code ?? '—'} · review rounds: ${attempt.review_rounds ?? '—'}`}</Text>
      {attempt.pr_url && <Text style={text}>PR: {attempt.pr_url}</Text>}
      {link(attempt.pr_url)}
    </View>)}
  </View>;
}
