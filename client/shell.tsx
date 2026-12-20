import { useEffect, useRef, useState } from 'react';
import type { PluginClientContext, PluginScreenProps, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { useHosts, useRpc } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import { ScrollView, Text, View } from 'react-native';
import { creation } from '../shared/copy';
import { deploymentsList, type DeploymentCatalog, type Observation } from '../shared/common';
import { claimOf, statusWord, useForeground, useObservationQuery } from './observation';
import type { CatalogEvidence } from './repository-catalog';
import { ActionButton } from './action-button';
import { Home } from './home';
import { HostServices, useHostServicesQuery } from './services';
import { IssueDetail } from './issue-detail';
import { Issues } from './issues';

// Legacy ids resolve to Home or issue detail, never separate screens.
export const routes = ['fleet', 'services', 'issues', 'runs', 'blockers'] as const;
export const navigation = ['fleet', 'issues', 'services'] as const;
function issueNumber(value?: string) {
  return value && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}
export function routeTitle(route: string, issue?: string) {
  if (route === 'fleet') return 'Home';
  if (route === 'services') return 'Services';
  const number = issueNumber(issue);
  if (number !== null) return `Issue #${number}`;
  return route === 'issues' ? 'Issues' : 'Home';
}
const title = routeTitle;
// Preserve the existing Home navigation parameter.
export const workSurface = 'work';

export function Sidebar({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const deploymentId = currentScreen?.params.deploymentId;
  return <SidebarRow icon="LayoutDashboard" label="Orbi" active={routes.some(route => currentScreen?.screenId === route)} onPress={() => openScreen({ screenId: 'fleet', params: deploymentId ? { deploymentId } : undefined })} />;
}
export function Shell({ route, openScreen, ...props }: PluginScreenProps & {
  route: string; openScreen: PluginClientContext['openScreen'];
}) {
  const manual = useRef(false);
  const [selectedService, setSelectedService] = useState<string | null>(null);
  // The list keeps its own scroll offset: Back from a diagnostic view returns to
  // the same place instead of jumping to the top of the Services screen.
  const listOffset = useRef(0);
  const restoreList = useRef(false);
  const scroller = useRef<ScrollView>(null);
  useEffect(() => { setSelectedService(props.params.create === 'true' ? 'create' : null); }, [props.host.id, props.params.create]);
  useEffect(() => {
    if (!restoreList.current || selectedService !== null) return;
    restoreList.current = false;
    // Restore the list offset; a host component without scrollTo is left alone.
    scroller.current?.scrollTo?.({ y: listOffset.current, animated: false });
  }, [selectedService]);
  const list = useRpc(deploymentsList);
  const hosts = useHosts();
  const foreground = useForeground();
  const connected = hosts.some(host => host.serverId === props.host.id && host.status === 'online');
  const query = useObservationQuery<DeploymentCatalog>({
    hostId: props.host.id, deploymentId: 'catalog', selector: 'deployments.list', foreground, connected,
    read: async (): Promise<Observation<DeploymentCatalog>> => {
      const input = manual.current ? { manualRefresh: true } : {};
      manual.current = false;
      const catalog = await list(input);
      const now = new Date().toISOString();
      // This envelope records transport freshness only, not deployment health or setup success.
      return { state: 'available', observedAt: now, lastSuccessfulAt: now, data: catalog, problems: catalog.problems };
    },
  });
  const requestedIssue = issueNumber(props.params.issue);
  const home = route === 'fleet' || ((route === 'runs' || route === 'blockers') && requestedIssue === null);
  const inventory = useHostServicesQuery({ hostId: props.host.id, connected: connected && (home || route === 'services'), foreground });
  const text = { color: props.theme.colors.foreground };
  const catalog = query.observation?.data;
  const refreshHost = async () => {
    if (!query.canRefresh) return;
    manual.current = true;
    await query.refresh();
    await inventory.refresh();
  };
  const catalogReadFailed = query.observation?.problems.some(problem => problem.code === 'refresh_failed') ?? false;
  const unconfiguredCatalog = catalog?.state === 'unconfigured' && !catalogReadFailed;
  const unconfiguredNotice = `No Orbi deployments found on ${props.host.label}.`;
  // A catalog that was actually read (configured, or confirmed unconfigured)
  // confirms this host's repository associations; a failed, invalid or loading
  // catalog cannot.
  const catalogConfirmed = !catalogReadFailed && (catalog?.state === 'configured' || unconfiguredCatalog);
  const serviceDetail = route === 'services' && selectedService !== null;
  const selectableEntries = catalog?.entries.filter(entry => entry.status === 'available') ?? [];
  // Home can fall back to the first available repository, but never retarget a stale detail link.
  const requested = props.params.deploymentId;
  const selectedDeployment = selectableEntries.find(entry => entry.id === requested)
    ?? (requested === undefined || home ? selectableEntries[0] : undefined);
  const featureKey = `${props.host.id}:${selectedDeployment?.id}:${selectedDeployment?.repo}`;
  const runId = props.params.runId && /^[0-9a-f]{8}$/.test(props.params.runId) ? props.params.runId : undefined;
  // The association's repository evidence: only a settled read confirms or rules
  // out a link. Until then it is pending, so an in-flight catalog is never shown
  // as a failed, absent or unauthorized deployment, and no action follows it.
  const catalogEvidence: CatalogEvidence = catalogConfirmed
    ? 'confirmed'
    : !catalog && !catalogReadFailed ? 'pending' : 'unavailable';
  // The catalog envelope's word; the claim decides it once and the shared word set
  // names it for the operator.
  const catalogClaim = claimOf(query.observation, { connected, foreground });
  const catalogWord = statusWord(catalogClaim.state, connected);
  const deploymentId = connected && catalogEvidence === 'pending' ? requested : selectedDeployment?.id;
  const deploymentParams: Record<string, string> = deploymentId ? { deploymentId } : {};
  const catalogProblems = query.observation?.problems ?? [];
  const target = (next: string) => next === 'fleet'
    ? { screenId: 'fleet', params: { ...deploymentParams, surface: workSurface } }
    : { screenId: next, params: deploymentParams };
  // One render of the shared repository block. The Services list hands it to the
  // service panel so host identity and service status lead; every other route,
  // and the service detail view, keeps today's position and suppression.
  const servicesList = route === 'services' && selectedService === null;
  const repositoryBlock = <View testID="orbi-catalog" style={{ gap: 8 }}>
    {/* The Paseo header already names the host on every route; repeating it here is noise. */}
    {!connected && <Text style={text}>Selected host is offline. No other host will be used.</Text>}
    {!foreground && <Text style={text}>App is in the background. Catalog reads are paused.</Text>}
    {catalogWord !== 'Current' && <Text accessibilityLabel={`Catalog transport: ${catalogWord}`} style={text}>{`Catalog: ${catalogWord}`}</Text>}
    {!!catalogProblems.length && <Text accessibilityRole="alert" style={text}>{catalogProblems.map(p => `${p.source}: ${p.code}`).join('; ')}</Text>}
    {!serviceDetail && (!catalog || unconfiguredCatalog || catalog.state === 'invalid' || catalogReadFailed) && <View accessibilityLabel="Orbi setup" testID="orbi-setup" style={{ gap: 8 }}>
      <Text style={text}>{!catalog
        ? (catalogClaim.state === 'loading' ? 'Loading the selected host catalog.' : 'Catalog unavailable. Reconnect the selected host or ask the operator to check the plugin, then Refresh.')
        : catalogReadFailed && !unconfiguredCatalog
          ? 'Catalog read failed. Reconnect the selected host or ask the operator to check the plugin, then Refresh.'
          : unconfiguredCatalog
            ? unconfiguredNotice
            : 'Issue reads are unavailable: the configured repository catalog is invalid. Check the user services and orbi.toml, then Refresh.'}</Text>
      {unconfiguredCatalog && <ActionButton theme={props.theme} label={creation.title} accessibilityName={creation.title}
        disabled={!connected || !foreground} onPress={() => route === 'services' ? setSelectedService('create')
          : openScreen({ screenId: 'services', params: { create: 'true' } })} />}
      {(catalogReadFailed || !catalog || catalog.state === 'invalid') && <ActionButton label={query.refreshing ? 'Refreshing' : 'Refresh'} accessibilityName="Refresh"
        disabled={!query.canRefresh} busy={query.refreshing} theme={props.theme} onPress={() => { void refreshHost(); }} />}
    </View>}
    {/* The configured-catalog listing and its repair instruction are repository facts
        about this host, not about the one service a detail view opened: another
        repository's rejection stays on every list route and never leads a detail. */}
    {!serviceDetail && catalog?.state === 'configured' && <>
      {catalog.entries.length === 0 && <Text style={text}>No configured deployments.</Text>}
      {catalog.entries.filter(entry => entry.status !== 'available').map((entry, index) => <View key={`${entry.id}:${index}`}>
        <Text style={text}>{entry.label} ({entry.repo}): {entry.status}</Text>
        {entry.problems.map((p, i) => <Text key={i} style={text}>{p.source}: {p.code}</Text>)}
        <Text style={text}>Check orbi.toml and labels, then Refresh.</Text>
      </View>)}
    </>}
  </View>;
  return <ScrollView ref={scroller} scrollEventThrottle={16}
    onScroll={event => { if (route === 'services' && selectedService === null) listOffset.current = event.nativeEvent.contentOffset.y; }}
    style={{ flex: 1, backgroundColor: props.theme.colors.surface0 }} contentContainerStyle={{ padding: props.layout.compact ? 16 : 24, gap: 12 }}>
    <View testID="orbi-navigation" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {navigation.map(next => <ActionButton key={next} label={title(next)} accessibilityName={`Open ${title(next)}`} selected={home ? next === 'fleet' : route === next}
        theme={props.theme} onPress={() => openScreen(target(next))} />)}
    </View>
    {route !== 'services' && (selectableEntries.length > 1 || (route === 'fleet' && selectableEntries.length === 1)) && <View testID="orbi-repositories" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {selectableEntries.map(entry => <ActionButton key={entry.id} label={`${entry.label} (${entry.repo})`}
        accessibilityName={`Select ${entry.label}`} selected={entry.id === selectedDeployment?.id} theme={props.theme}
        onPress={() => openScreen({ screenId: route, params: { deploymentId: entry.id } })} />)}
    </View>}
    {!servicesList && repositoryBlock}
    {route === 'services' ? <HostServices
      hostId={props.host.id} hostLabel={props.host.label} connected={connected} foreground={foreground}
      theme={props.theme} compact={props.layout.compact}
      entries={catalog?.entries ?? null} catalogUnconfigured={unconfiguredCatalog} catalogEvidence={catalogEvidence}
      openScreen={openScreen} query={inventory} refreshHost={refreshHost} selected={selectedService} repositoryBlock={repositoryBlock}
      onSelect={label => setSelectedService(label)}
      onBack={() => { restoreList.current = true; setSelectedService(null); }} />
      : home ? selectedDeployment && <Home key={featureKey} theme={props.theme} hostId={props.host.id} selected={selectedDeployment}
          connected={connected} foreground={foreground} inventory={inventory.observation} refreshHost={refreshHost} openScreen={openScreen} />
        : selectedDeployment && <View testID="orbi-issues" style={{ gap: 12 }}>
          {requestedIssue !== null
            ? <IssueDetail key={`${featureKey}:${requestedIssue}:${runId ?? ''}`} issue={requestedIssue} runId={runId} deploymentLabel={selectedDeployment.label} deploymentId={selectedDeployment.id} repo={selectedDeployment.repo} hostId={props.host.id} connected={connected} foreground={foreground} theme={props.theme} openScreen={openScreen} />
            : <Issues key={featureKey} deploymentLabel={selectedDeployment.label} deploymentId={selectedDeployment.id} repo={selectedDeployment.repo} hostId={props.host.id} connected={connected} foreground={foreground} theme={props.theme} openScreen={openScreen} />}
        </View>}
  </ScrollView>;
}
