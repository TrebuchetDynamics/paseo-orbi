import { useRpc, type PluginClientContext, type PluginScreenProps } from '@getpaseo/plugin/client';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { answerText, failureText, labelText, relabelMessage } from '../shared/copy';
import { issuesAnswer, issuesRelabel } from '../shared/issues';
import type { Overview } from '../shared/overview';
import { ActionButton } from './action-button';
import { useBoard } from './board';
import { OverviewHeader, useOverview } from './home';
import type { Reach } from './observation';
import { Disclosure, ListRow } from './ui';

type Theme = PluginScreenProps['theme'];
type Stop = Overview['needsYou'][number];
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

function groupRows(rows: Stop[]) {
  const decisions: Stop[] = [], recovering: Stop[] = [];
  const groups = new Map<string, Stop[]>();
  for (const row of rows) {
    if (row.class === 'recovering') recovering.push(row);
    else if (row.reason.question && !row.answered) decisions.push(row);
    else {
      const key = `${row.deploymentId}:${row.reason.failure?.reason_code ?? row.reason.labelRole}`;
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
  }
  return { decisions, groups, recovering };
}

function cause({ failure, labelRole }: Stop['reason']) {
  if (!failure) return labelText(labelRole);
  if (failure.reason_code === 'base_ci_red') return 'The base branch check is failing. These resume after it is fixed.';
  return failureText(failure.reason_code);
}

type Result = { summary: string; retried?: Stop; error?: { row: Stop; message: string } };

type Props = Reach & { hostId: string; theme: Theme; openScreen: PluginClientContext['openScreen'] };

export function NeedsYou(props: Props) {
  const board = useBoard(props.hostId, props);
  return <NeedsYouRows {...props} board={board} />;
}

export function NeedsYouRows({ hostId, theme, openScreen, deploymentId, board, ...reach }: Props & {
  deploymentId?: string; board: ReturnType<typeof useBoard>;
}) {
  const query = useOverview(hostId, reach);
  const relabel = useRpc(issuesRelabel);
  const [pending, setPending] = useState<Stop[]>();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const all = query.data?.needsYou ?? [];
  const rows = deploymentId ? all.filter(row => row.deploymentId === deploymentId) : all;
  const { decisions, groups, recovering } = groupRows(rows);
  const enabled = !query.unavailable('needsYou');
  const text = { color: theme.colors.foreground };
  const stopped = (row: Stop) => board.claim.reach && !board.claim.stale && board.observation?.data?.services.find(service =>
    service.deploymentId === row.deploymentId && service.state === 'stopped');
  const open = (row: Stop) => () => openScreen({ screenId: 'issues', params: { deploymentId: row.deploymentId, issue: String(row.number) } });

  // The confirmation owns its issue list even if a poll regroups or removes rows.
  async function retry(batch: Stop[]) {
    setBusy(true);
    let retried = 0, changed = 0, remaining = batch.length;
    let error: Result['error'];
    for (const row of batch) {
      remaining--;
      try {
        const response = await relabel({ deploymentId: row.deploymentId, issue: row.number, action: 'retry' });
        if (response.ok) retried++;
        else if (response.partial === 'blocked_removed') {
          error = { row, message: `#${row.number} was unblocked but not queued.` };
          break;
        } else if (response.reason === 'stale') changed++;
        else {
          error = { row, message: `#${row.number}: ${relabelMessage('retry', response)}` };
          break;
        }
      } catch {
        error = { row, message: `#${row.number} may have changed. Check it before you retry.` };
        break;
      }
    }
    const summary = [`Retried ${retried}`, changed && `${changed} changed`, remaining && `${remaining} not tried`].filter(Boolean).join(' · ');
    setResult({ summary, error, retried: retried ? batch[0] : undefined });
    setPending(undefined);
    setBusy(false);
    query.refresh();
  }

  function issue(row: Stop, showRepo = false) {
    const question = row.reason.question;
    const meta = showRepo ? [row.repoLabel, question?.summary].filter(Boolean).join(' · ') : undefined;
    return <View key={`${row.deploymentId}:${row.number}`}>
      <ListRow theme={theme} tone="attention" title={`#${row.number} ${row.title}`} meta={meta} onPress={open(row)} />
      <Answer key={question?.id} theme={theme} row={row} enabled={enabled} open={open(row)} refresh={query.refresh} />
    </View>;
  }
  const error = result?.error;
  const retried = result?.retried;
  const service = retried && stopped(retried);
  return <View testID="orbi-needs" style={{ gap: 12 }}>
    <OverviewHeader theme={theme} query={query} section="needsYou" count={rows.length} title="Needs you" />
    {pending && <View style={{ gap: 6 }}>
      <Text style={text}>Retry for {pending[0].repoLabel}? {pending.map(row => `#${row.number}`).join(', ')}</Text>
      <View style={actions}>
        <ActionButton theme={theme} label="Confirm retry" accessibilityName="Confirm retry" variant="primary" busy={busy} disabled={!enabled} onPress={() => void retry(pending)} />
        <ActionButton theme={theme} label="Cancel" accessibilityName="Cancel" disabled={busy} onPress={() => setPending(undefined)} />
      </View>
    </View>}
    {result && <Text style={text}>{result.summary}</Text>}
    {error && <View>
      <Text accessibilityRole="alert" style={text}>{error.message}</Text>
      <ActionButton theme={theme} label={`Open #${error.row.number}`} accessibilityName={`Open #${error.row.number}`} onPress={open(error.row)} />
    </View>}
    {service && <View>
      <Text style={text}>Orbi is stopped for {retried.repoLabel}. Start it to pick these up.</Text>
      <ActionButton theme={theme} label="Open service" accessibilityName="Open service" onPress={() => openScreen({ screenId: 'services', params: { service: service.group } })} />
    </View>}
    {!rows.length && query.complete('needsYou') && <Text style={text}>Nothing needs you.</Text>}
    {decisions.map(row => issue(row, true))}
    {Array.from(groups, ([key, group]) => {
      const first = group[0];
      const eligible = group.filter(row => row.retryable);
      const label = `Retry ${eligible.length}`;
      const list = group.map(row => issue(row));
      return <View key={key} style={{ gap: 6 }}>
        <Text accessibilityRole="header" style={{ ...text, fontWeight: '600' }}>{`${first.repoLabel} · ${group.length} · ${cause(first.reason)}${stopped(first) ? ' · Stopped' : ''}`}</Text>
        {eligible.length > 0 && <ActionButton theme={theme} label={label} accessibilityName={label} disabled={!enabled || !!pending || query.refreshing} onPress={() => setPending(eligible)} />}
        {group.length > 3 ? <Disclosure theme={theme} label="issues">{list}</Disclosure> : list}
      </View>;
    })}
    {recovering.length > 0 && <Disclosure theme={theme} label="Recovering on their own">{recovering.map(row => issue(row, true))}</Disclosure>}
  </View>;
}
