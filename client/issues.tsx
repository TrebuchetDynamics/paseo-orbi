import { ActionButton } from './action-button';
import { ProblemDiagnostics, LabeledInput, ListRow, Sheet } from './ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createIssueText as copy, labelText, jobText, refusedCopy, suggestText } from '../shared/copy';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useRpc, type PluginClientContext, type PluginScreenProps } from '@getpaseo/plugin/client';
import { IssueActions } from './issue-detail';
import { issuesSuggest, issuesSuggestions, jobsList } from '../shared/jobs';
import { issuesGet, type IssueDetail, issuesCreate, issuesList, issuesSearch, lifecycleBadge, issueBrowseStates, issueBrowseStateTitle, issueLabelShortcuts, validIssueLabel, type IssueBrowseState, type IssuePage } from '../shared/issues';
import { claimOf, repairGuidance, statusWord, useObservationQuery } from './observation';

type Props = { deploymentId: string; hostId: string; repo: string; connected: boolean; foreground: boolean; theme: PluginScreenProps['theme']; openScreen: PluginClientContext['openScreen'] };

function stage(badge: string | null, state: string) {
  if (!badge?.startsWith('ai-') || badge === 'ai-planning' || badge === 'ai-paused') return state;
  return labelText(badge === 'ai-ready' ? 'queue' : badge.slice(3).replaceAll('-', '_'));
}

function stageTone(badge: string | null) {
  switch (badge) {
    case 'ai-in-progress': return 'running';
    case 'ai-blocked': case 'ai-needs-detail': return 'attention';
    case 'ai-ready': case 'ai-awaiting-merge': return 'waiting';
    case 'ai-merged': return 'ok';
    default: return 'muted';
  }
}

function ExistingSuggestion({ props, issue, open }: { props: Props; issue: number; open: (issue: number) => void }) {
  const { deploymentId, theme } = props;
  const get = useRpc(issuesGet);
  const detail = useObservationQuery<IssueDetail>({ ...props, selector: `suggestion:${props.repo}:${issue}`,
    read: () => get({ deploymentId, issue }) });
  const observation = detail.observation;
  const queue = (observation?.state === 'available' || observation?.state === 'partial') && observation.data?.actions.includes('queue');
  const label = suggestText.open(issue);
  return <>
    <ActionButton theme={theme} label={label} accessibilityName={label} onPress={() => open(issue)} />
    <IssueActions deploymentId={deploymentId} issue={issue} theme={theme} actions={queue ? ['queue'] : []}
      enabled={detail.canRefresh} refresh={detail.refresh} />
  </>;
}

function Suggestions({ props, open, prefill }: { props: Props; open: (issue: number) => void; prefill: (title: string, body: string) => void }) {
  const { deploymentId, hostId, theme } = props;
  const list = useRpc(jobsList), read = useRpc(issuesSuggestions), start = useRpc(issuesSuggest);
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const enabled = props.connected && props.foreground;
  const query = useQuery({
    queryKey: ['paseo-orbi', hostId, deploymentId, `issues.suggestions:${props.repo}`], enabled, retry: false,
    queryFn: async () => {
      const job = (await list({ deploymentId })).find(j => j.action === 'suggest');
      const cards = !job || job.state === 'succeeded' ? await read({ deploymentId }) : null;
      return { job, cards };
    },
    refetchInterval: ({ state }) => {
      if (state.error || state.data?.job?.state === 'running') return 5000;
      const saved = state.data?.cards;
      return saved ? Math.max(1000, Date.parse(saved.observedAt) + 86400000 - Date.now()) : false;
    },
  });
  const { job, cards } = query.data ?? {};
  const running = job?.state === 'running';
  const submit = async () => {
    setSending(true); setConfirm(false); setError('');
    try {
      const result = await start({ deploymentId, count: 3 });
      if ('refused' in result) setError(refusedCopy[result.refused]);
      await query.refetch();
    } catch { setError(suggestText.failed); }
    finally { setSending(false); }
  };
  const text = { color: theme.colors.foreground };
  const message = error || (query.isError ? suggestText.failed : job && job.state !== 'succeeded' ? jobText(job, undefined, query.dataUpdatedAt) : '');
  return <>
    <ActionButton theme={theme} label={suggestText.suggest} accessibilityName={suggestText.suggest} expanded={confirm}
      disabled={!enabled} busy={sending || running} onPress={() => setConfirm(!confirm)} />
    {confirm && !running && <>
      <Text style={text}>{suggestText.budget}</Text>
      <ActionButton theme={theme} label={suggestText.confirm} accessibilityName={suggestText.confirm} disabled={!enabled || query.isLoading} onPress={submit} />
    </>}
    {!!message && <Text accessibilityLiveRegion="polite" style={text}>{message}</Text>}
    {cards?.items.length === 0 && <Text style={text}>{suggestText.empty}</Text>}
    {cards?.items.map((item, i) => <View key={`${cards.observedAt}:${i}`} style={{ gap: 6, padding: 12, borderWidth: 1, borderRadius: 8, borderColor: theme.colors.border }}>
      <Text style={{ ...text, fontWeight: '600' }}>{item.title}</Text>
      <Text style={text}>{item.why}</Text>
      <Text style={{ ...text, fontFamily: 'monospace' }}>{item.code}</Text>
      {item.kind === 'new' ? <ActionButton theme={theme} label={suggestText.create} accessibilityName={suggestText.create} onPress={() => prefill(item.title, item.body)} />
        : <ExistingSuggestion props={props} issue={item.issue} open={open} />}
    </View>)}
  </>;
}

function NewIssue(props: Props & { onCreated: (issue: number) => void }) {
  const { theme, deploymentId, hostId, repo, connected, onCreated } = props;
  const [expanded, setExpanded] = useState(false);
  const create = useRpc(issuesCreate);
  const client = useQueryClient();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [queue, setQueue] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const draft = issuesCreate.input.safeParse({ deploymentId, title, body, queue });
  const submit = async () => {
    if (!draft.success || busy) return;
    setBusy(true); setError('');
    const result = await create(draft.data).catch(() => ({ ok: false, reason: 'failed' } as const));
    if (!result.ok) {
      setBusy(false); setError(copy.error(repo, result.reason));
      return;
    }
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, deploymentId], refetchType: 'none',
      predicate: query => String(query.queryKey[3]).startsWith(`issues.list:${repo}:`) });
    setBusy(false); setExpanded(false); setTitle(''); setBody(''); setQueue(true);
    onCreated(result.issue);
  };
  return <>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <ActionButton theme={theme} variant="primary" label={copy.newIssue} accessibilityName={copy.newIssue} expanded={expanded} disabled={busy} onPress={() => setExpanded(!expanded)} />
      {!expanded && <Suggestions props={props} open={onCreated} prefill={(title, body) => {
        setTitle(title); setBody(body); setQueue(true); setError(''); setExpanded(true);
      }} />}
    </View>
    {expanded && <>
      <LabeledInput theme={theme} label={copy.title} value={title} onChangeText={setTitle} maxLength={256} editable={!busy} />
      <LabeledInput theme={theme} label={copy.body} value={body} onChangeText={setBody} multiline maxLength={60000} editable={!busy} style={{ minHeight: 100, textAlignVertical: 'top' }} />
      <ActionButton theme={theme} label={copy.toggle(queue)} accessibilityName={copy.queue} selected={queue} disabled={busy} onPress={() => setQueue(!queue)} />
      {!!error && <Text accessibilityRole="alert" style={{ color: theme.colors.foreground }}>{error}</Text>}
      <ActionButton theme={theme} variant="primary" label={copy.create} accessibilityName={copy.create} disabled={!connected || !draft.success} busy={busy} onPress={submit} />
    </>}
  </>;
}

export function Issues(props: Props) {
  const { theme, deploymentId } = props;
  const [page, setPage] = useState(1);
  const [browseState, setBrowseState] = useState<IssueBrowseState>('open');
  const [label, setLabel] = useState<string | null>(null);
  const [menu, setMenu] = useState<'state' | 'label' | 'other' | null>(null);
  const [draft, setDraft] = useState('');
  const [issueText, setIssueText] = useState('');
  const term = issueText.trim();
  const number = term.replace(/^#/, '');
  const lookup = /^[1-9]\d*$/.test(number) && Number.isSafeInteger(Number(number));
  const title = term.length >= 3 && !/^#?\d+$/.test(term) ? term : '';
  const [searchText, setSearchText] = useState('');
  useEffect(() => {
    setSearchText('');
    if (!title) return;
    const timer = setTimeout(() => setSearchText(title), 500);
    return () => clearTimeout(timer);
  }, [title]);
  const pending = !!title && title !== searchText;
  const read = useRpc(issuesList), search = useRpc(issuesSearch);
  const query = useObservationQuery<IssuePage>({ ...props, ...(title ? {
    selector: `issues.search:${props.repo}:${pending ? '' : title}`, poll: pending ? 'manual' : false,
    read: () => search({ deploymentId, text: title }),
  } : {
    selector: `issues.list:${props.repo}:${browseState}:${label ?? ''}:${page}`,
    read: () => read({ deploymentId, page, state: browseState, ...(label === null ? {} : { label }) }),
  }) });
  const applyFilter = (state: IssueBrowseState, next: string | null) => {
    setBrowseState(state); setLabel(next); setPage(1); setMenu(null);
  };
  const open = (issue: number) => props.openScreen({ screenId: 'issues', params: { deploymentId, issue: String(issue) } });
  const validDraft = validIssueLabel(draft);
  const observation = query.observation;
  const data = observation?.data;
  const claim = claimOf(observation, props);
  const limit = data?.hasNextPage && page === 10;
  const status = statusWord(claim.state, props.connected);
  const text = { color: theme.colors.foreground };
  const line = { flexDirection: 'row', gap: 8 } as const;
  const stateTitle = (state: IssueBrowseState) => state === 'all' ? 'All' : issueBrowseStateTitle(state);
  return <View style={{ gap: 8 }}>
    <NewIssue {...props} onCreated={open} />
    <LabeledInput theme={theme} label="Search issues or #number" value={issueText} autoCapitalize="none" onChangeText={setIssueText} />
    <View testID="orbi-issue-filters" style={{ ...line, alignItems: 'center' }}>
      {!title && <>
        <ActionButton theme={theme} label={`${stateTitle(browseState)} ▾`} accessibilityName={`State: ${stateTitle(browseState)}`} expanded={menu === 'state'} onPress={() => setMenu('state')} />
        <ActionButton theme={theme} label={`${label ?? 'All labels'} ▾`} accessibilityName={`Label: ${label ?? 'All labels'}`} style={{ flexShrink: 1 }} expanded={menu === 'label'} onPress={() => setMenu('label')} />
      </>}
      <ActionButton theme={theme} variant="quiet" label="Refresh" accessibilityName="Refresh issue page" busy={query.refreshing}
        disabled={!query.canRefresh || pending} onPress={() => { void query.refresh(); }} />
    </View>
    <Sheet theme={theme} title="State" open={menu === 'state'} onOpenChange={() => setMenu(null)}
      items={issueBrowseStates.map(next => ({ id: next, title: stateTitle(next), onPress: () => applyFilter(next, label) }))} />
    <Sheet theme={theme} title="Label" open={menu === 'label'} onOpenChange={() => setMenu(current => current === 'label' ? null : current)}
      items={[...[null, ...issueLabelShortcuts].map(next => ({ id: next ?? 'all', title: next ?? 'All labels', onPress: () => applyFilter(browseState, next) })),
        { id: 'other', title: 'Other label…', onPress: () => { setDraft(label ?? ''); setMenu('other'); } }]} />
    {lookup && <ListRow theme={theme} title={`Open #${number}`} onPress={() => open(Number(number))} />}
    {(limit || status !== 'Current') && <Text style={text}>{limit && status === 'Current' ? 'Limit' : status}</Text>}
    {!title && menu === 'other' && <>
      <LabeledInput theme={theme} label="Exact label filter" value={draft} onChangeText={setDraft} autoCapitalize="none" />
      {draft && !validDraft ? <Text accessibilityRole="alert" style={text}>A label filter is 1-100 printable characters and cannot contain commas.</Text> : null}
      <ActionButton theme={theme} label="Apply" accessibilityName="Apply label filter" disabled={!validDraft} onPress={() => applyFilter(browseState, draft)} />
    </>}
    <ProblemDiagnostics theme={theme} problems={observation?.problems} />
    {[...new Set(observation?.problems.flatMap(({ code }) => repairGuidance[code] ?? []))].map(message => <Text key={message} style={text}>{message}</Text>)}
    {data && <>
      {!data.records.length && (!title || observation?.state === 'available') && <Text style={text}>{title ? 'No matching issues.' : data.hasNextPage
        ? 'No issues on this observed page. Pull-request entries are excluded; continue to the next page.'
        : 'No issues on this observed page.'}</Text>}
      <View>
        {data.records.map((issue, index) => <ListRow key={issue.number} theme={theme} divider={index > 0}
          title={`#${issue.number} ${issue.title}`} tone={stageTone(issue.badge)}
          meta={`${stage(issue.badge, issue.state)} · ${updatedAge(issue.updatedAt)}${issue.warning ? ' · Evidence warning: conflicting lifecycle labels.' : ''}`}
          labels={issue.labelDetails?.filter(label => !lifecycleBadge(label.role)).map(label => label.name)} onPress={() => open(issue.number)} />)}
      </View>
      {!title && <View style={{ ...line, alignItems: 'center' }}>
        <ActionButton theme={theme} variant="quiet" label="Previous" accessibilityName="Previous page" disabled={page === 1} onPress={() => setPage(page - 1)} />
        <Text style={text}>Page {page}</Text>
        <ActionButton theme={theme} variant="quiet" label="Next" accessibilityName="Next page" disabled={!data.hasNextPage || page >= 10} onPress={() => setPage(page + 1)} />
      </View>}
    </>}
  </View>;
}

function updatedAge(updatedAt: string, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(updatedAt)) / 60000));
  if (!Number.isFinite(minutes)) return 'unknown';
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
}
