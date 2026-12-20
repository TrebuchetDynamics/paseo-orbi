import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRpc, type PluginHostProps } from '@getpaseo/plugin/client';
import { deploymentsAct, deploymentsCandidates, jobsList, repositoryName } from '../shared/jobs';
import { creation as copy, jobText, missingHelper, refusedCopy } from '../shared/copy';
import { ActionButton } from './action-button';
import { LabeledInput } from './ui';

export function NewDeployment({ hostId, hostLabel, theme, active, onBack, linked, onSelect }: {
  hostId: string; hostLabel: string; theme: PluginHostProps['theme']; active: boolean; onBack: () => void;
  linked: (repo: string) => string | undefined; onSelect: (label: string) => void;
}) {
  const candidates = useRpc(deploymentsCandidates);
  const call = useRpc(deploymentsAct);
  const list = useRpc(jobsList);
  const client = useQueryClient();
  const [repo, setRepo] = useState('');
  const [model, setModel] = useState<string>();
  const [slots, setSlots] = useState(1);
  const [allowMetered, setMetered] = useState(false);
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);
  const [id, setId] = useState<string>();
  const choices = useQuery({ queryKey: ['paseo-orbi', hostId, 'deployments.candidates'], enabled: active && !id,
    queryFn: () => candidates({}), retry: false });
  const jobs = useQuery({ queryKey: ['paseo-orbi', hostId, 'jobs.list', id], enabled: active && !!id, retry: false,
    queryFn: async () => (await list({})).find(job => job.id === id) ?? null,
    refetchInterval: ({ state }) => state.error || state.data?.state === 'running' ? 2000 : false });
  const job = jobs.data;
  const finished = job?.state === 'succeeded' || job?.state === 'failed';
  useEffect(() => {
    if (!finished) return;
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'catalog', 'deployments.list'] });
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'host', 'services.inventory'] });
  }, [finished, client, hostId]);
  const label = job?.state === 'succeeded' ? linked(repo) : undefined;
  // Paseo keeps this route mounted beneath the pushed service details.
  const openedJob = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!active || !label || openedJob.current === id) return;
    openedJob.current = id;
    onSelect(label);
  }, [active, id, label, onSelect]);
  const text = { color: theme.colors.foreground };
  const models = choices.data?.models ?? [];
  const modelKey = model ?? models[0]?.key;
  const matches = choices.data?.repositories.filter(row => row.nameWithOwner.toLowerCase().includes(repo.toLowerCase())) ?? [];
  const disabled = !active || !repositoryName.safeParse(repo).success || !modelKey || choices.isError ||
    matches.some(row => row.deployed && row.nameWithOwner.toLowerCase() === repo.toLowerCase());
  async function submit() {
    if (disabled || sending || !modelKey) return;
    setSending(true);
    setNotice('');
    try {
      const result = await call({ action: 'create', repo, modelKey, slots, allowMetered });
      if ('jobId' in result) setId(result.jobId);
      else setNotice(result.refused === 'checkout_conflict' ? copy.conflict(repo)
        : result.refused === 'helper_missing' ? missingHelper(hostLabel) : refusedCopy[result.refused]);
    } catch { setNotice(copy.unknown); }
    finally { setSending(false); }
  }
  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={{ ...text, fontWeight: '600' }}>{copy.title} · {hostLabel}</Text>
    <ActionButton theme={theme} label={copy.back} accessibilityName={copy.back} onPress={onBack} />
    {sending || id ? <Text style={text} accessibilityLiveRegion="polite">{sending ? copy.setup
      : jobs.isError || job === null ? copy.unknown : !job ? copy.starting : job.state === 'succeeded' ? copy.success
      : job.reason === 'checkout_conflict' ? copy.conflict(repo) : jobText(job)}</Text>
      : choices.isError ? <Text style={text}>{copy.unavailable}</Text>
      : !choices.data ? <Text style={text}>{copy.loading}</Text> : <>
        <LabeledInput theme={theme} label={copy.repo} value={repo} autoCapitalize="none" autoCorrect={false}
          onChangeText={value => { setRepo(value.trim()); setNotice(''); }} />
        {matches.map(({ nameWithOwner, deployed }) => {
          const title = deployed ? `${nameWithOwner} · ${copy.deployed}` : nameWithOwner;
          return <ActionButton key={nameWithOwner} theme={theme} label={title} accessibilityName={title} disabled={deployed}
            selected={repo === nameWithOwner} onPress={() => { setRepo(nameWithOwner); setNotice(''); }} />;
        })}
        <Text style={text}>{models.length ? copy.model : copy.none}</Text>
        {models.map(({ key, provider, model, count }) => {
          const title = copy.modelLabel(provider, model, count);
          return <ActionButton key={key} theme={theme} label={title} accessibilityName={title} selected={key === modelKey} onPress={() => setModel(key)} />;
        })}
        <ActionButton theme={theme} label={allowMetered ? `✓ ${copy.paid}` : copy.paid} accessibilityName={copy.paid} selected={allowMetered} onPress={() => setMetered(!allowMetered)} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <ActionButton theme={theme} label="−" accessibilityName={copy.decrease} disabled={slots <= 1} onPress={() => setSlots(slots - 1)} />
          <Text style={text}>{copy.slots}: {slots}</Text>
          <ActionButton theme={theme} label="+" accessibilityName={copy.increase} disabled={slots >= 5} onPress={() => setSlots(slots + 1)} />
        </View>
        {!!notice && <Text style={text} accessibilityRole="alert">{notice}</Text>}
        <ActionButton theme={theme} label={copy.submit} accessibilityName={copy.submit} variant="primary" disabled={disabled} onPress={() => void submit()} />
      </>}
  </View>;
}
