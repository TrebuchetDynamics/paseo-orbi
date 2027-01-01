import { useRpc, type PluginScreenProps } from '@getpaseo/plugin/client';
import { Modal } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Text } from 'react-native';
import { servicesWork } from '../shared/board';
import { sessionsList, sessionsStart, type Sessions, type StartSession } from '../shared/sessions';
import { ActionButton } from './action-button';
import { ListRow, relativeTime } from './ui';

type Props = Pick<PluginScreenProps, 'theme' | 'navigation'> & {
  hostId: string; hostLabel: string; deploymentId: string; deploymentLabel: string; issue?: number;
};

function useSessions(hostId: string, deploymentId: string) {
  const list = useRpc(sessionsList);
  return useQuery({ queryKey: ['paseo-orbi', hostId, deploymentId, sessionsList.name],
    queryFn: () => list({ deploymentId }), retry: false, gcTime: 0 });
}

function SessionRows({ theme, query, sessions, busy, open }: {
  theme: Props['theme']; query: ReturnType<typeof useSessions>; sessions: Sessions['sessions']; busy?: boolean; open: (id: string) => void;
}) {
  const text = { color: theme.colors.foreground };
  return <>
    {query.isPending && <Text style={text}>Reading sessions…</Text>}
    {query.isError && <Text style={text}>Sessions unavailable. Reopen Session to try again.</Text>}
    {sessions.map(session => <ListRow key={session.agentId} theme={theme} title={session.title || 'Untitled session'}
      meta={`${session.status} · ${relativeTime(session.updatedAt) ?? 'just now'}`} disabled={busy} onPress={() => open(session.agentId)} />)}
  </>;
}

export function RecentSessions(props: Props) {
  const { hostId, deploymentId, theme, navigation } = props;
  const query = useSessions(hostId, deploymentId);
  return <>
    <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontWeight: '600' }}>Sessions</Text>
    <SessionRows theme={theme} query={query} sessions={query.data?.sessions.slice(0, 3) ?? []}
      open={agentId => navigation?.openAgent({ agentId, serverId: hostId })} />
    <SessionButton {...props} label="All sessions" />
  </>;
}

export function SessionButton({ label = 'Session', ...props }: Props & { label?: string }) {
  const [open, setOpen] = useState(false);
  if (!props.navigation) return null;
  return <>
    <ActionButton theme={props.theme} label={label} accessibilityName={label} onPress={() => setOpen(true)} />
    {open && <SessionSheet {...props} close={() => setOpen(false)} />}
  </>;
}

function SessionSheet({ theme, navigation, hostId, hostLabel, deploymentId, deploymentLabel, issue, close }: Props & { close: () => void }) {
  const start = useRpc(sessionsStart), work = useRpc(servicesWork);
  const query = useSessions(hostId, deploymentId);
  const running = useQuery({ queryKey: ['paseo-orbi', hostId, servicesWork.name, issue],
    queryFn: () => work({}), enabled: issue !== undefined, retry: false, gcTime: 0 });
  const [purpose, setPurpose] = useState<StartSession['purpose']>();
  const [choice, setChoice] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const starting = useRef(false);
  const choices = query.data?.choices ?? [];
  const choiceKey = choice ?? choices[0]?.key;
  const sessions = [...(query.data?.sessions ?? [])];
  if (issue) sessions.sort((a, b) => Number(b.issue === issue) - Number(a.issue === issue));
  const text = { color: theme.colors.foreground };
  function open(agentId: string) {
    close();
    navigation?.openAgent({ agentId, serverId: hostId });
  }
  async function submit() {
    if (starting.current || !purpose || !choiceKey) return;
    starting.current = true;
    setBusy(true);
    const result = await start({ deploymentId, purpose, choiceKey, ...(purpose === 'unblock' && { issue }) })
      .catch(() => ({ refused: 'failed' } as const));
    if ('agentId' in result) return open(result.agentId);
    setError(result.refused === 'failed' ? 'The session may not have started. Check the list before trying again.'
      : 'Session unavailable. Check the issue and model selection.');
    setPurpose(undefined);
    setChoice(undefined);
    await query.refetch();
    starting.current = false;
    setBusy(false);
  }
  const option = (value: StartSession['purpose'], label: string) => <ActionButton theme={theme} label={label} accessibilityName={label}
    selected={purpose === value} disabled={busy} onPress={() => setPurpose(value)} />;
  return <Modal title={deploymentLabel} open onOpenChange={next => { if (!next && !starting.current) close(); }}>
    <Modal.Content contentContainerStyle={{ gap: 8 }}>
      {!!error && <Text style={text}>{error}</Text>}
      {running.data?.work.some(row => row.deploymentId === deploymentId && row.issue?.number === issue) &&
        <Text style={text}>Orbi is working on this. A session can look and advise, but it does not control the worker.</Text>}
      <SessionRows theme={theme} query={query} sessions={sessions} busy={busy} open={open} />
      {query.isSuccess && (choices.length ? <>
        {issue !== undefined && option('unblock', `Unblock #${issue}`)}
        {option('plan', 'Plan new issues')}
        {option('open', 'Empty session')}
        {purpose && <>
          {choices.map(({ key, label }) => <ActionButton key={key} theme={theme} label={label} accessibilityName={label}
            selected={key === choiceKey} disabled={busy} onPress={() => setChoice(key)} />)}
          <Text style={text}>This starts an agent on {hostLabel} and can use your model account.</Text>
          <ActionButton theme={theme} variant="primary" label="Start session" accessibilityName="Start session" busy={busy} onPress={() => void submit()} />
        </>}
      </> : <Text style={text}>No session models found. Start any session in Paseo once, then come back.</Text>)}
    </Modal.Content>
  </Modal>;
}
