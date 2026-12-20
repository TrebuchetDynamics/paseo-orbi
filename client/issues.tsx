import { ActionButton } from './action-button';
import { LabeledInput, Row, Section } from './ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createIssueText as copy, labelText, jobText, refusedCopy, suggestText } from '../shared/copy';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useRpc, type PluginClientContext, type PluginScreenProps } from '@getpaseo/plugin/client';
import { IssueActions } from './issue-detail';
import { issuesSuggest, issuesSuggestions, jobsList } from '../shared/jobs';
import { issuesGet, type IssueDetail, issuesCreate, issuesList, issueBrowseStates, issueBrowseStateTitle, issueLabelShortcuts, validIssueLabel, type IssueBrowseState, type IssuePage } from '../shared/issues';
import { claimOf, repairGuidance, statusWord, useObservationQuery } from './observation';
import { LabelChips } from './label-chip';

type Props = { deploymentLabel: string; deploymentId: string; hostId: string; repo: string; connected: boolean; foreground: boolean; theme: PluginScreenProps['theme']; openScreen: PluginClientContext['openScreen'] };

function stage(badge: string | null, state: string) {
  if (!badge?.startsWith('ai-') || badge === 'ai-planning' || badge === 'ai-paused') return state;
  return labelText(badge === 'ai-ready' ? 'queue' : badge.slice(3).replaceAll('-', '_'));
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
    <ActionButton theme={theme} label={copy.newIssue} accessibilityName={copy.newIssue} expanded={expanded} disabled={busy} onPress={() => setExpanded(!expanded)} />
    {!expanded && <Suggestions props={props} open={onCreated} prefill={(title, body) => {
      setTitle(title); setBody(body); setQueue(true); setError(''); setExpanded(true);
    }} />}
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
    <NewIssue {...props} onCreated={open} />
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
