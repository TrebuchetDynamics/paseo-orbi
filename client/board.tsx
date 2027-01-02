import { SessionButton } from './session-sheet';
import { useRpc, type PluginClientContext, type PluginScreenProps } from '@getpaseo/plugin/client';
import { useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Text, View } from 'react-native';
import { servicesBoard, servicesWork, type Board, type Work } from '../shared/board';
import { ActionButton } from './action-button';
import { RecentMerges, useOverview } from './home';
import { claimOf, useObservationQuery, type Reach } from './observation';
import { HostActions, useAccount } from './services';
import { formatLocalTime } from './time';
import { ListRow, ProblemDiagnostics } from './ui';

const states = { failed: 'Failed', running: 'Running', idle: 'Idle', stopped: 'Stopped', unknown: 'Unknown' };
const setup = { ok: '', invalid: 'Check orbi.toml', missing: 'Not set up', unknown: 'Setup not read yet' };
const rank = { failed: 0, running: 1, idle: 3, stopped: 4, unknown: 5 };

function useSnapshot<T extends Board | Work>(hostId: string, reach: Reach, selector: string, read: (input: { manualRefresh?: boolean }) => Promise<T>) {
  const manual = useRef(false);
  const query = useObservationQuery<T>({ hostId, ...reach, deploymentId: 'host', selector, read: async () => {
    const input = manual.current ? { manualRefresh: true } : {};
    manual.current = false;
    const data = await read(input);
    return { state: data.state, observedAt: data.observedAt, lastSuccessfulAt: data.state === 'unavailable' ? null : data.observedAt,
      data, problems: data.problems };
  } });
  return { ...query, claim: claimOf(query.observation, reach), refresh: () => { manual.current = true; void query.refresh(); } };
}

export function useBoard(hostId: string, reach: Reach) {
  return useSnapshot(hostId, reach, servicesBoard.name, useRpc(servicesBoard));
}

export function useWork(hostId: string, reach: Reach) {
  return useSnapshot(hostId, reach, servicesWork.name, useRpc(servicesWork));
}

function currentIssue(deploymentId: string | null, work: ReturnType<typeof useSnapshot<Work>>) {
  const rows = work.observation?.data?.work.filter(row => row.deploymentId === deploymentId) ?? [];
  const issue = rows.find(row => row.issue)?.issue;
  if (issue) return `#${issue.number} ${issue.title}`;
  if (rows.some(row => row.read === 'reading')) return 'Reading issue…';
  if (rows.length) return rows.some(row => row.read === 'failed') ? 'Issue unavailable' : 'No issue reported yet';
  if (work.claim.reading) return 'Reading issue…';
  return work.claim.reach && work.claim.state === 'available' ? 'No issue reported yet' : 'Issue unavailable';
}

export function ServiceBoard({ connected, foreground, hostBusy, refreshHost, ...props }: Reach & {
  theme: PluginScreenProps['theme']; hostId: string; hostLabel: string; removed?: string; navigation?: PluginScreenProps['navigation'];
  hostBusy: boolean; refreshHost: () => Promise<void>; openScreen: PluginClientContext['openScreen'];
}) {
  const { hostId, theme, openScreen } = props;
  const client = useQueryClient();
  const reach = { connected, foreground };
  const board = useBoard(hostId, reach);
  const work = useWork(hostId, reach);
  const overview = useOverview(hostId, reach);
  const { claim, observation } = board;
  const account = useAccount(props, claim.reach);
  const busy = hostBusy || board.refreshing || work.refreshing || overview.refreshing || account.refreshing;
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['paseo-orbi', hostId, 'host', 'services.inventory'] });
    board.refresh(); work.refresh(); overview.refresh(); account.refresh(); void refreshHost();
  };
  const services = observation?.data?.services ?? [];
  const summary = Object.entries(states).flatMap(([state]) => {
    const count = services.filter(service => service.state === state).length;
    return count ? [`${count} ${state}`] : [];
  }).join(' · ');
  const rows = services.map(service => {
    const { state, deploymentId } = service;
    const repo = overview.data?.repos.find(row => row.deploymentId === deploymentId);
    const needs = overview.complete('needsYou') ? repo?.needsYou : undefined;
    const priority = needs && (state === 'idle' || state === 'stopped') ? 2 : rank[state];
    const activity = state === 'running' ? currentIssue(deploymentId, work)
      : repo && overview.complete('queued') ? `${repo.queued} queued` : undefined;
    return { service, needs, priority, activity };
  }).sort((a, b) => a.priority - b.priority || a.service.label.localeCompare(b.service.label));
  const text = { color: theme.colors.foreground };
  const lastSeen = claim.stale && observation?.lastSuccessfulAt ? `Last seen ${formatLocalTime(observation.lastSuccessfulAt)}` : '';
  return <View testID="orbi-board" style={{ gap: 12 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
      {!!summary && claim.reach && !claim.stale && <Text style={text}>{summary}</Text>}
      <ActionButton theme={theme} variant="quiet" label="Refresh" accessibilityName="Refresh" disabled={!claim.reach} busy={busy} onPress={refresh} />
    </View>
    {claim.reach && <HostActions {...props} />}
    {claim.reading && <Text style={text}>Reading services…</Text>}
    {claim.state === 'partial' && <Text style={text}>Partial · units may be missing.</Text>}
    {claim.state === 'available' && !rows.length && <Text style={text}>No Orbi units found.</Text>}
    {connected && claim.state === 'unavailable' && observation && <Text style={text}>Services unavailable. Check host access, then Refresh.</Text>}
    <ProblemDiagnostics theme={theme} problems={observation?.problems} />
    <View>
      {rows.map(({ service, needs, activity }, index) => {
        const { group, label, model, state } = service;
        return <View key={group} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <ListRow theme={theme} testID={`orbi-family-${group}`} divider={index > 0}
              title={[label, states[state], lastSeen].filter(Boolean).join(' · ')}
              tone={state === 'failed' || needs ? 'attention' : state === 'running' ? 'running' : 'muted'}
              meta={activity} secondMeta={[setup[service.setup], model?.model, model?.thinking].filter(Boolean).join(' · ')}
              trailing={needs ? `${needs} ${needs === 1 ? 'needs' : 'need'} you` : undefined}
              onPress={() => openScreen({ screenId: 'services', params: { service: group } })} />
          </View>
          {service.deploymentId && <SessionButton key={service.deploymentId} navigation={props.navigation} theme={theme}
            hostId={hostId} hostLabel={props.hostLabel} deploymentId={service.deploymentId} deploymentLabel={label} />}
        </View>;
      })}
    </View>
    <RecentMerges theme={theme} openScreen={openScreen} query={overview} />
    {account.footer}
  </View>;
}
