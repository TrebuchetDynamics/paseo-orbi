import './helpers/host';
import { host } from './helpers/host';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { Shell } from '../client/shell';
import { formatLocalTime } from '../client/time';
import type { DeploymentCatalog } from '../shared/common';
import { classifyIssue, issuesGet, issuesList, labelForeground, labelLuminance, neutralLabelColor, type IssueSummary } from '../shared/issues';
import { servicesInventory, type InventoryGroup, type InventoryUnit, type ServiceInventory } from '../shared/services';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const stamp = '2026-11-19T18:00:00.000Z';
const repo = 'Example/project';
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  host.hosts.splice(1);
  host.hosts[0] = { serverId: 'host-a', label: 'Host A', status: 'online' };
  vi.useRealTimers();
});
const demo: DeploymentCatalog['entries'][number] = { id: 'demo', label: 'Demo', repo, adapter: 'orbi-0.7.41-release', status: 'available', problems: [], controls: null };
const second = { ...demo, id: 'second', label: 'Second', repo: 'Other/repository' };
const rejected = { ...demo, id: 'rejected', label: 'Rejected', repo: 'Other/repo', status: 'invalid_config' as const, problems: [{ source: 'config' as const, code: 'config_mismatch' as const }] };
const catalog = (entries: DeploymentCatalog['entries']): DeploymentCatalog => ({ state: 'configured', problems: [], entries });
const issue = (number: number, overrides: Partial<IssueSummary> = {}): IssueSummary => ({
  number, title: `Issue ${number}`, url: `https://github.com/${repo}/issues/${number}`,
  githubState: 'open', updatedAt: stamp, labels: [], ...classifyIssue('open', []), ...overrides,
});
const pageAt = (records: IssueSummary[], overrides: { state?: 'open' | 'closed' | 'all'; label?: string | null; hasNextPage?: boolean; repo?: string } = {}) => issuesList.output.parse({
  state: 'available', observedAt: stamp, lastSuccessfulAt: stamp, problems: [],
  data: { repo: overrides.repo ?? repo, page: 1, hasNextPage: overrides.hasNextPage ?? false, dependencyStatus: 'unknown', state: overrides.state ?? 'open', label: overrides.label ?? null, records },
});
const unavailable = (code: 'auth_denied' | 'rate_limited') => ({
  state: 'unavailable' as const, observedAt: stamp, lastSuccessfulAt: null, data: null, problems: [{ source: 'github' as const, code }],
});
const unit = (id: string, kind: InventoryUnit['kind'], activeState: string | null, subState: string | null): InventoryUnit =>
  ({ id, kind, runtime: activeState === null ? null : { loadState: 'loaded', activeState, subState }, unitFileState: 'enabled' } as InventoryUnit);
const family = (label: string, association: InventoryGroup['association'], deploymentId: string | null, units: InventoryUnit[]): InventoryGroup =>
  ({ label, kind: 'runner-family', association, deploymentId, units });
const inventory = (value: Partial<ServiceInventory> & Pick<ServiceInventory, 'state'>): ServiceInventory => servicesInventory.output.parse({
  observedAt: stamp,
  sources: [
    { source: 'runtime', state: 'complete', observedAt: stamp, problems: [] },
    { source: 'installed', state: 'complete', observedAt: stamp, problems: [] },
  ],
  problems: [], groups: [], ...value,
});
// Failed-first: orbi has a failed worker, orbi-demo is idle and orbi-core is transitional.
const hostA = inventory({ state: 'complete', groups: [
  family('orbi-demo', 'matched', 'demo', [unit('orbi-demo@1.service', 'service', 'inactive', 'dead'), unit('orbi-demo@1.timer', 'timer', 'active', 'waiting')]),
  family('orbi', 'unmatched', null, [unit('orbi@1.service', 'service', 'failed', 'failed'), unit('orbi@1.timer', 'timer', 'active', 'waiting')]),
  family('orbi-core', 'unmatched', null, [unit('orbi-core@1.service', 'service', 'activating', 'start')]),
] });
const props = (id = 'host-a'): PluginScreenProps => ({
  theme: { colors: { surface0: '#111', surface1: '#222', surface2: '#2a2a2a', border: '#555', foreground: '#eee', foregroundMuted: '#aaa', accent: '#abc', accentForeground: '#000', statusSuccess: '#0f0', statusWarning: '#ff0', statusDanger: '#f00' } },
  host: { id, label: host.hosts.find(item => item.serverId === id)?.label ?? 'Host A' },
  layout: { compact: true, platform: 'ios' }, params: {},
} as PluginScreenProps);
beforeEach(() => {
  host.readCatalog.mockReset().mockResolvedValue(catalog([demo]));
  host.readInventory.mockReset().mockResolvedValue(inventory({ state: 'off' }));
  host.readIssues.mockReset().mockResolvedValue(pageAt([issue(42)]));
  host.readIssue.mockReset();
  host.readFleet.mockReset().mockResolvedValue({ state: 'available', observedAt: stamp, lastSuccessfulAt: stamp, problems: [] });
  host.openExternalUrl.mockReset().mockResolvedValue(undefined);
});
const settle = async () => { for (let n = 0; n < 3; n++) await act(async () => { await vi.advanceTimersByTimeAsync(2); }); };
async function render(params: PluginScreenProps['params'] = {}, theme?: PluginScreenProps['theme'], route = 'fleet') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cleanups.push(() => client.clear());
  const openScreen = vi.fn();
  const tree = (id = 'host-a', nextRoute = route, next = params) => <QueryClientProvider client={client}><Shell {...props(id)} {...(theme ? { theme } : {})} params={next} route={nextRoute} openScreen={openScreen} /></QueryClientProvider>;
  let renderer!: ReactTestRenderer;
  vi.useFakeTimers(); vi.setSystemTime(new Date(stamp));
  await act(async () => { renderer = create(tree()); });
  cleanups.push(async () => { await act(async () => renderer.unmount()); });
  await settle();
  const press = async (label: string) => { await act(async () => renderer.root.findByProps({ accessibilityLabel: label }).props.onPress()); await settle(); };
  const switchTo = async (id: string, nextRoute = route, next = params) => { await act(async () => renderer.update(tree(id, nextRoute, next))); await settle(); };
  return { renderer, client, press, switchTo, openScreen };
}
const text = (renderer: ReactTestRenderer) => renderer.root.findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
const rowText = (row: ReactTestInstance) => row.findAllByType('Text' as any).map(node => node.children.join('')).join('\n');
const row = (renderer: ReactTestRenderer, number: number) => renderer.root.findByProps({ testID: `orbi-work-issue-${number}` });
const navLabels = ['Open Home', 'Open Issues', 'Open Services'];
const contrast = (left: string, right: string) => {
  const [high, low] = [labelLuminance(left), labelLuminance(right)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
};

describe('Work first screen', () => {
  it('opens on Work with real issue rows, wrapping titles, label chips and read-only actions', async () => {
    const longTitle = 'Implement the repository work dashboard, keeping this deliberately long issue title wrapping across several lines on a phone';
    const labels = ['ai-ready', 'good first issue', 'help wanted', 'documentation', 'frontend', 'accessibility', 'needs review', 'backlog'];
    const colors = ['#00ff00', '#0d1117', '#808080', '#ffff00', '#0000ff', '#123456', '#abcdef', neutralLabelColor];
    const many = labels.map((name, index) => ({ name, color: colors[index] }));
    host.readIssues.mockResolvedValue(pageAt([issue(42, { title: longTitle, labels, labelDetails: many })]));
    host.readInventory.mockResolvedValue(hostA);
    const { renderer, openScreen } = await render();
    const page = text(renderer);
    // Persistent Home / Issues / Services navigation is the first surface, then the
    // configured repository's real issue rows; no service accordion, no Fleet title.
    expect(page.startsWith('Home\nIssues\nServices')).toBe(true);
    // The persistent navigation already names the Work surface: no duplicate
    // inner Work · host title is rendered.
    expect(page).not.toContain('Work · Host A');
    expect(page).toContain('Repository: Demo (Example/project)');
    // #138: a current issue read names its freshness with the shared word set.
    expect(page).toContain('Issues: Current');
    expect(page).not.toContain('Issues: available');
    expect(page.indexOf('Open issues')).toBeLessThan(page.indexOf('#42'));
    expect(page).not.toContain('Host A · Fleet');
    expect(page).not.toContain('Services (technical details)');
    expect(renderer.root.findAllByProps({ testID: 'orbi-host-services' })).toHaveLength(0);
    // Row identity: open-issue icon, number and the full title, never truncated.
    const open = row(renderer, 42);
    expect(rowText(open)).toContain(`#42 ${longTitle}`);
    expect(open.findByProps({ accessibilityLabel: 'Open issue' })).toBeDefined();
    const title = open.findAllByType('Text' as any).find(node => node.children.join('') === `#42 ${longTitle}`)!;
    expect(title.props.numberOfLines).toBeUndefined();
    expect(title.parent?.props.style).toMatchObject({ flexShrink: 1 });
    // Literal GitHub-style chips: repository colors, contrast ink, wrapping names.
    const chips = open.findAll(node => node.props.testID === 'orbi-label-chip');
    expect(chips.map(chip => chip.findByType('Text' as any).children.join(''))).toEqual(labels);
    for (const [index, chip] of chips.entries()) {
      expect(chip.props.style.backgroundColor).toBe(colors[index]);
      expect(chip.findByType('Text' as any).props.style.color).toBe(labelForeground(colors[index]));
      expect(contrast(chip.findByType('Text' as any).props.style.color, colors[index])).toBeGreaterThanOrEqual(4.5);
    }
    expect(chips[0].parent?.props.style).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
    // Read-only contextual actions with separate 44-unit targets.
    const inspect = open.findByProps({ accessibilityLabel: 'Inspect issue 42' });
    expect(inspect.props.accessibilityRole).toBe('button');
    expect(inspect.props.style({ pressed: false })).toMatchObject({ minHeight: 44 });
    expect(inspect.findAll(node => node.type === ('ExternalLink' as any))).toHaveLength(0);
    const link = open.findAll(node => node.type === ('ExternalLink' as any));
    expect(link).toHaveLength(1);
    expect(link[0].props.accessibilityLabel).toBe(`Open ${repo} issue 42 on GitHub`);
    const reads = host.readIssues.mock.calls.length;
    await act(async () => link[0].props.onPress());
    expect(host.openExternalUrl).toHaveBeenLastCalledWith(`https://github.com/${repo}/issues/42`);
    expect(host.readIssues).toHaveBeenCalledTimes(reads);
    await act(async () => inspect.props.onPress());
    expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: 'demo', issue: '42' } });
    // No mutation affordance anywhere on Work.
    expect(renderer.root.findAll(node => typeof node.props.accessibilityLabel === 'string'
      && /^(Retry|Requeue|Merge|Approve|Restart|Stop service)$/.test(node.props.accessibilityLabel))).toHaveLength(0);
  });

  it('opens the selected issue detail from a Work row and keeps the page bounded', async () => {
    const detail = issuesGet.output.parse({
      state: 'available', observedAt: stamp, lastSuccessfulAt: stamp, problems: [],
      data: {
        issue: issue(42), mergeEvidence: 'unknown',
        reports: {
          selectedRunId: null, attribution: null, complete: false, problems: [],
          progress: { status: 'missing', attribution: null }, failure: { status: 'missing', attribution: null },
          scene: { status: 'missing', attribution: null }, baseCi: { status: 'missing', attribution: null },
          question: { status: 'missing', attribution: null }, questionUrl: null, answer: { status: 'missing', attribution: null },
          mergedReceipt: { status: 'missing', attribution: null }, prIdentity: { status: 'missing' },
        },
        dependencies: { complete: true, observedAt: stamp, records: [], problems: [] },
      },
    });
    host.readIssue.mockResolvedValue(detail);
    host.readIssues.mockResolvedValue(pageAt([issue(42)], { hasNextPage: true }));
    const { renderer, openScreen, switchTo } = await render();
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Inspect issue 42' }).props.onPress());
    expect(openScreen).toHaveBeenCalledWith({ screenId: 'issues', params: { deploymentId: 'demo', issue: '42' } });
    // The continuation names the bounded page without claiming a repository total.
    expect(text(renderer)).toContain('More issues are available; continue in Issues.');
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Continue browsing issues' }).props.onPress());
    expect(openScreen).toHaveBeenLastCalledWith({ screenId: 'issues', params: { deploymentId: 'demo' } });
    // The exact path: a deep-linked Issues screen opens with that number selected.
    await switchTo('host-a', 'issues', { deploymentId: 'demo', issue: '42' });
    await settle();
    expect(host.readIssue).toHaveBeenLastCalledWith({ deploymentId: 'demo', issue: 42 });
    expect(text(renderer)).toContain('Issue #42');
    expect(text(renderer)).toContain('Dependencies: no open blockers observed');
  });

  it('defaults a confirmed unconfigured landing to Services and never repeats the setup notice', async () => {
    const notice = "Repositories aren’t linked. Link repositories to see GitHub issues.";
    host.readCatalog.mockResolvedValue({ state: 'unconfigured', entries: [], problems: [] });
    // The default landing (fleet without an explicit Work request) navigates once.
    const landing = await render();
    expect(landing.openScreen).toHaveBeenCalledWith({ screenId: 'services', params: {} });
    expect(host.readIssues).not.toHaveBeenCalled();
    expect(landing.renderer.root.findAllByProps({ testID: 'orbi-work-issues' })).toHaveLength(0);
    // An explicit Work navigation keeps Work on screen and shows the notice once.
    const explicit = await render({ surface: 'work' });
    expect(explicit.openScreen).not.toHaveBeenCalledWith(expect.objectContaining({ screenId: 'services' }));
    expect(text(explicit.renderer).split(notice)).toHaveLength(2);
    // Unlinked repositories make issue data unavailable; they never read as an
    // empty open-issue list.
    expect(text(explicit.renderer)).not.toContain('No open issues');
    expect(host.readIssues).not.toHaveBeenCalled();
    // The Services screen shows the same single notice with a guide that only
    // explains the operator procedure and starts no read or settings write.
    const services = await render({}, undefined, 'services');
    const servicesText = text(services.renderer).split(notice);
    expect(servicesText).toHaveLength(2);
    expect(services.renderer.root.findAllByProps({ testID: 'orbi-host-services' })).toHaveLength(1);
    expect(text(services.renderer)).not.toContain('PASEO_ORBI_CONFIG');
    const reads = host.readCatalog.mock.calls.length;
    await services.press('Setup guide');
    expect(text(services.renderer)).toContain('PASEO_ORBI_CONFIG');
    expect(text(services.renderer)).toContain('explicitly reload');
    expect(text(services.renderer)).toContain('does not configure authorization');
    expect(host.readCatalog.mock.calls.length).toBe(reads);
    expect(services.renderer.root.findAllByProps({ accessibilityLabel: 'Refresh' })).toHaveLength(0);
    expect(services.renderer.root.findAllByProps({ accessibilityLabel: 'Refresh services' })).toHaveLength(0);
    expect(host.readIssues).not.toHaveBeenCalled();
  });

  it('replaces the pending Work message when the first catalog read fails', async () => {
    let failCatalog!: (error: Error) => void;
    host.readCatalog.mockImplementationOnce(() => new Promise((_, reject) => { failCatalog = reject; }));
    const { renderer } = await render();
    const blocked = () => renderer.root.findByProps({ testID: 'orbi-work-blocked' }).props.children;
    expect(blocked()).toBe('Reading the selected host repository catalog…');
    await act(async () => failCatalog(new Error('catalog read failed')));
    await settle();
    expect(blocked()).toContain('Repository catalog unavailable');
    expect(blocked()).not.toContain('Reading');
  });

  it('keeps invalid and rejected catalogs readable without a feature read', async () => {
    host.readCatalog.mockReset().mockResolvedValue({ state: 'invalid', entries: [], problems: [{ source: 'config', code: 'invalid_config' }] });
    const invalid = await render();
    expect(text(invalid.renderer)).toContain('this host configuration is invalid');
    expect(text(invalid.renderer)).toContain('config: invalid_config');
    expect(host.readIssues).not.toHaveBeenCalled();
    await act(async () => invalid.renderer.root.findByProps({ accessibilityLabel: 'Setup guide' }).props.onPress());
    expect(text(invalid.renderer)).toContain('PASEO_ORBI_CONFIG');

    host.readCatalog.mockReset().mockResolvedValue(catalog([rejected]));
    const none = await render();
    expect(text(none.renderer)).toContain('No available configured repository.');
    expect(text(none.renderer)).toContain('config_mismatch');
    expect(host.readIssues).not.toHaveBeenCalled();
  });

  it('uses the available repository of a partial catalog and keeps rejected entries readable but unselectable', async () => {
    host.readCatalog.mockResolvedValue(catalog([rejected, demo]));
    const { renderer } = await render();
    expect(text(renderer)).toContain('Repository: Demo (Example/project)');
    expect(host.readIssues).toHaveBeenCalledWith({ deploymentId: 'demo', page: 1, state: 'open' });
    expect(text(renderer)).toContain('Rejected (Other/repo): invalid_config');
    // Only one available repository, so no selector is needed.
    expect(renderer.root.findAll(node => typeof node.props.accessibilityLabel === 'string'
      && node.props.accessibilityLabel.startsWith('Select '))).toHaveLength(0);
  });

  it('names unavailable GitHub reads with a concrete repair and never claims an empty list', async () => {
    host.readIssues.mockResolvedValue(unavailable('auth_denied'));
    const denied = await render();
    const deniedText = text(denied.renderer);
    expect(deniedText).toContain('Issues: Unavailable');
    expect(deniedText).toContain('github: auth_denied');
    expect(deniedText).toContain("daemon user's existing gh authentication");
    expect(deniedText).not.toContain('No open issues found.');
    expect(denied.renderer.root.findAllByProps({ testID: 'orbi-work-empty' })).toHaveLength(0);
    expect(denied.renderer.root.findByProps({ accessibilityLabel: 'Refresh issues' }).props.disabled).toBe(false);

    host.readIssues.mockReset().mockResolvedValue(unavailable('rate_limited'));
    const limited = await render();
    expect(text(limited.renderer)).toContain('github: rate_limited');
    expect(text(limited.renderer)).toContain("wait for GitHub's retry/reset gate");
    expect(text(limited.renderer)).not.toContain('No open issues found.');
  });

  it('never claims a read in progress when a pending host goes offline', async () => {
    let finish!: (value: unknown) => void;
    host.readIssues.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { renderer, switchTo } = await render();
    expect(text(renderer)).not.toContain('#42 Issue 42');
    host.hosts[0].status = 'offline';
    await switchTo('host-a');
    const offline = text(renderer);
    expect(offline).toContain('Issues: Offline');
    expect(offline).not.toContain('Issues: Loading');
    expect(offline).toContain('Selected host is offline.');
    expect(renderer.root.findByProps({ accessibilityLabel: 'Refresh issues' }).props.disabled).toBe(true);
    const blocked = host.readIssues.mock.calls.length;
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Refresh issues' }).props.onPress());
    expect(host.readIssues.mock.calls.length).toBe(blocked);
    await act(async () => { finish(pageAt([issue(42)])); await settle(); });
    expect(text(renderer)).not.toContain('#42 Issue 42');
  });

  it('retains rows as stale after a failed refresh with Last seen and no absence or count claim', async () => {
    host.readIssues.mockResolvedValue(pageAt([issue(42), issue(43)]));
    const { renderer, press } = await render();
    expect(text(renderer)).toContain('#42 Issue 42');
    host.readIssues.mockRejectedValue(new Error('SECRET'));
    await press('Refresh issues');
    const visible = text(renderer);
    expect(visible).toContain('Issues: Stale');
    // #134: the stale marker and the observation times are local, not raw ISO.
    expect(visible).toContain(`Last seen ${formatLocalTime(stamp)}`);
    expect(visible).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    expect(visible).toContain('#42 Issue 42');
    expect(visible).toContain('filesystem: refresh_failed');
    expect(visible).not.toContain('No open issues found.');
    expect(visible).not.toContain('SECRET');
  });

  it('switches open, closed, all and exact-label filters server-side and discards a superseded late response', async () => {
    host.readIssues.mockImplementation(async input => pageAt([issue(input.page, {
      title: `${String(input.state ?? 'open').toUpperCase()}_${input.label ?? 'ALL'}_TITLE`,
      labels: input.label === undefined ? [] : [input.label],
      labelDetails: input.label === undefined ? [] : [{ name: input.label, color: '#00ff00' }],
      githubState: input.state === 'closed' ? 'closed' : 'open',
      ...classifyIssue(input.state === 'closed' ? 'closed' : 'open', input.label === undefined ? [] : [input.label]),
    })], { state: (input.state ?? 'open') as 'open' | 'closed' | 'all', label: input.label ?? null }));
    const { renderer, press, client } = await render();
    expect(text(renderer)).toContain('OPEN_ALL_TITLE');
    await press('Browse closed issues');
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 1, state: 'closed' });
    expect(text(renderer)).toContain('CLOSED_ALL_TITLE');
    expect(text(renderer)).not.toContain('OPEN_ALL_TITLE');
    expect(row(renderer, 1).findByProps({ accessibilityLabel: 'Closed issue' })).toBeDefined();
    await press('Filter by label ai-ready');
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 1, state: 'closed', label: 'ai-ready' });
    expect(text(renderer)).toContain('CLOSED_ai-ready_TITLE');
    expect(row(renderer, 1).findAll(node => node.props.testID === 'orbi-label-chip')
      .map(chip => chip.findByType('Text' as any).children.join(''))).toEqual(['ai-ready']);
    await press('All labels');
    expect(text(renderer)).toContain('CLOSED_ALL_TITLE');
    expect(text(renderer)).not.toContain('CLOSED_ai-ready_TITLE');
    await press('Browse open issues');
    let finishLate!: (value: unknown) => void;
    host.readIssues.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
    await press('Filter by label ai-ready');
    await press('Filter by label ai-planning');
    expect(text(renderer)).toContain('OPEN_ai-planning_TITLE');
    const reads = host.readIssues.mock.calls.length;
    await act(async () => {
      finishLate(pageAt([issue(999, { title: 'LATE_OPEN_TITLE', labels: ['ai-ready'], labelDetails: [{ name: 'ai-ready', color: '#00ff00' }], ...classifyIssue('open', ['ai-ready']) })], { label: 'ai-ready' }));
      await settle();
    });
    expect(text(renderer)).not.toContain('LATE_OPEN_TITLE');
    expect(text(renderer)).toContain('OPEN_ai-planning_TITLE');
    expect(host.readIssues.mock.calls.length).toBe(reads);
    for (const [state, label] of [['closed', ''], ['closed', 'ai-ready'], ['open', ''], ['open', 'ai-planning']] as const)
      expect(client.getQueryData(['paseo-orbi', 'host-a', 'demo', `issues.list:${repo}:${state}:${label}:1`])).toBeDefined();
    expect(client.getQueryData(['paseo-orbi', 'host-a', 'demo', `issues.list:${repo}:open:ai-ready:1`])).toBeUndefined();
  });

  it('keeps the linked repository on both Services actions while the catalog loads', async () => {
    host.readCatalog.mockImplementationOnce(() => new Promise(() => {}));
    const { press, openScreen } = await render({ deploymentId: 'second' });
    for (const label of ['View services', 'Open Services']) {
      await press(label);
      expect(openScreen).toHaveBeenLastCalledWith({ screenId: 'services', params: { deploymentId: 'second' } });
    }
  });

  it('falls back on Home when the requested repository is no longer available', async () => {
    const { renderer, press, openScreen } = await render({ deploymentId: 'removed' });
    expect(text(renderer)).toContain('Repository: Demo (Example/project)');
    await press('Open Issues');
    expect(openScreen).toHaveBeenLastCalledWith({ screenId: 'issues', params: { deploymentId: 'demo' } });
  });

  it('carries the Home repository through Issues and Services', async () => {
    host.readCatalog.mockResolvedValue(catalog([demo, second]));
    const { renderer, press, switchTo, openScreen } = await render();
    for (const [label, route] of [['Select Second', 'fleet'], ['Open Issues', 'issues'], ['Open Services', 'services'], ['Open Home', 'fleet']]) {
      await press(label);
      const target = openScreen.mock.lastCall![0];
      expect(target).toMatchObject({ screenId: route, params: { deploymentId: 'second' } });
      await switchTo('host-a', target.screenId, target.params);
      expect(renderer.root.findByProps({ accessibilityLabel: 'Select Second' }).props.accessibilityState.selected).toBe(true);
      if (route === 'issues') expect(text(renderer)).toContain('Issues · Second (Other/repository)');
    }
  });

  it('keeps host identity authoritative for rows, repository choice and a late previous-host response', async () => {
    host.readCatalog.mockResolvedValue(catalog([demo, second]));
    host.readInventory.mockResolvedValue(hostA);
    host.readIssues.mockImplementation(async input => pageAt([issue(42, { title: input.deploymentId === 'second' ? 'SECOND_REPOSITORY_TITLE' : 'HOST_A_TITLE' })]));
    const { renderer, press, switchTo, openScreen } = await render();
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 1, state: 'open' });
    await press('Select Second');
    expect(openScreen).toHaveBeenLastCalledWith({ screenId: 'fleet', params: { deploymentId: 'second' } });
    await switchTo('host-a', 'fleet', openScreen.mock.lastCall![0].params);
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'second', page: 1, state: 'open' });
    expect(text(renderer)).toContain('SECOND_REPOSITORY_TITLE');
    let finishLate!: (value: unknown) => void;
    host.readIssues.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
    await press('Browse closed issues');
    host.hosts.push({ serverId: 'host-b', label: 'Host B', status: 'online' });
    host.readIssues.mockImplementation(async () => pageAt([issue(42, { title: 'HOST_B_TITLE' })]));
    await switchTo('host-b');
    expect(text(renderer)).toContain('Repository: Demo (Example/project)');
    expect(text(renderer)).toContain('HOST_B_TITLE');
    expect(text(renderer)).not.toContain('HOST_A_TITLE');
    expect(text(renderer)).not.toContain('SECOND_REPOSITORY_TITLE');
    expect(host.readIssues).toHaveBeenLastCalledWith({ deploymentId: 'demo', page: 1, state: 'open' });
    await act(async () => { finishLate(pageAt([issue(500, { title: 'LATE_HOST_A_TITLE' })])); await settle(); });
    expect(text(renderer)).not.toContain('LATE_HOST_A_TITLE');
    expect(text(renderer)).toContain('HOST_B_TITLE');
  });

  it('shows the Work service health as text and navigates through a separate View services action', async () => {
    host.readInventory.mockResolvedValue(hostA);
    const { renderer, press, openScreen } = await render();
    const health = () => renderer.root.findByProps({ testID: 'orbi-work-health' });
    // Current complete evidence is readable text, never a control.
    expect(health().props.accessibilityRole).toBeUndefined();
    expect(health().findAll(node => node.type === ('Pressable' as any))).toHaveLength(0);
    expect(health().children.join('')).toBe('1 of 3 service groups needs attention');
    // A separate existing button carries the navigation and a 44-unit target.
    const view = () => renderer.root.findByProps({ accessibilityLabel: 'View services' });
    expect(view().props).toMatchObject({ accessibilityRole: 'button', accessibilityState: { disabled: false, busy: false } });
    expect(view().props.style({ pressed: false })).toMatchObject({ minHeight: 44 });
    expect(view().findByType('Text' as any).children.join('')).toBe('View services');
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Services summary' })).toHaveLength(0);
    // No inventory rows, slots or controls are embedded on Work.
    expect(renderer.root.findAllByProps({ testID: 'orbi-host-services' })).toHaveLength(0);
    expect(renderer.root.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('orbi-family-'))).toHaveLength(0);
    // The button opens this host's Services screen and keeps the selected deployment.
    await press('View services');
    expect(openScreen).toHaveBeenLastCalledWith({ screenId: 'services', params: { deploymentId: 'demo' } });
    // A retained, offline or undecided inventory publishes no attention count.
    host.hosts[0].status = 'offline';
    const offline = await render({}, undefined, 'services');
    expect(text(offline.renderer)).toContain('Services: Offline');
    expect(text(offline.renderer)).toContain('Offline · current activity unknown');
    expect(text(offline.renderer)).not.toMatch(/\d+ of \d+ (?:observed )?groups? needs? attention/);
    const offlineWork = await render({ surface: 'work' });
    expect(offlineWork.renderer.root.findByProps({ testID: 'orbi-work-health' }).children.join('')).toBe('Service check unavailable · current activity unknown');
    expect(text(offlineWork.renderer)).toContain('Selected host is offline. No other host will be used.');
  });

  it('derives the service health copy from the observed count and never claims all-clear without current evidence', async () => {
    const health = (renderer: ReactTestRenderer) => renderer.root.findByProps({ testID: 'orbi-work-health' }).children.join('');
    const running = (label: string) => family(label, 'unmatched', null, [unit(`${label}@1.service`, 'service', 'active', 'running')]);
    // The acceptance case: ten clean observed groups read as plain text.
    host.readInventory.mockResolvedValue(inventory({ state: 'complete', groups: Array.from({ length: 10 }, (_, index) => running(`orbi-svc${index}`)) }));
    expect(health((await render()).renderer)).toBe('10 service groups · No failures observed');
    // Count and pluralization follow the actual observation.
    host.readInventory.mockResolvedValue(inventory({ state: 'complete', groups: [running('orbi')] }));
    expect(health((await render()).renderer)).toBe('1 service group · No failures observed');
    host.readInventory.mockResolvedValue(inventory({ state: 'complete', groups: [running('orbi'), running('orbi-other')] }));
    expect(health((await render()).renderer)).toBe('2 service groups · No failures observed');
    host.readInventory.mockResolvedValue(inventory({ state: 'complete', groups: [family('orbi', 'unmatched', null, [unit('orbi@1.service', 'service', 'failed', 'failed')])] }));
    expect(health((await render()).renderer)).toBe('1 of 1 service group needs attention');
    // A partial check names only what it observed and never reads as all-clear.
    host.readInventory.mockResolvedValue(inventory({ state: 'partial', groups: [running('orbi'), running('orbi-other')] }));
    const partial = await render();
    expect(health(partial.renderer)).toBe('2 service groups observed · Partial check, so groups and failures may be missing');
    expect(text(partial.renderer)).not.toContain('No failures observed');
    // Off, denied and loading evidence report the limitation, never a count.
    host.readInventory.mockReset().mockResolvedValue(inventory({ state: 'off' }));
    expect(health((await render()).renderer)).toBe('Service check off · current activity unknown');
    host.readInventory.mockResolvedValue(inventory({ state: 'unavailable' }));
    expect(health((await render()).renderer)).toBe('Service check unavailable · current activity unknown');
    host.readInventory.mockReset().mockImplementationOnce(() => new Promise(() => {}));
    expect(health((await render()).renderer)).toBe('Reading host services · current activity unknown');
    // A failed refresh keeps no current count: the retained evidence reads as stale.
    host.readInventory.mockReset().mockResolvedValue(inventory({ state: 'complete', groups: [running('orbi')] }));
    const stale = await render();
    expect(health(stale.renderer)).toBe('1 service group · No failures observed');
    host.readInventory.mockRejectedValue(new Error('SECRET'));
    await act(async () => { await vi.advanceTimersByTimeAsync(31000); await settle(); });
    expect(health(stale.renderer)).toBe('Service check stale · current activity unknown');
    expect(health(stale.renderer)).not.toMatch(/\d+ service group/);
    expect(text(stale.renderer)).not.toContain('SECRET');
    // A stale envelope outranks the payload word only when retained evidence
    // qualifies it: an off or unavailable answer carries no observation rows, so a
    // failed recheck keeps the answer the check actually gave.
    for (const [state, copy] of [
      ['off', 'Service check off · current activity unknown'],
      ['unavailable', 'Service check unavailable · current activity unknown'],
    ] as const) {
      host.readInventory.mockReset().mockResolvedValue(inventory({ state }));
      const retained = await render();
      expect(health(retained.renderer)).toBe(copy);
      host.readInventory.mockRejectedValue(new Error('SECRET'));
      await act(async () => { await vi.advanceTimersByTimeAsync(31000); await settle(); });
      expect(health(retained.renderer)).toBe(copy);
      expect(health(retained.renderer)).not.toContain('stale');
      expect(text(retained.renderer)).not.toContain('SECRET');
    }
  });

  it('declares width-independent wrapping, 44-unit targets and screen-reader names for 360/390/430 phone layouts', async () => {
    const longLabel = 'A Very Long Repository Label That Must Wrap Instead Of Clipping On A Narrow Phone';
    const longRepo = 'VeryLongOrganizationNameForPhoneLayouts/very-long-repository-name-for-phone-layouts';
    host.readCatalog.mockResolvedValue(catalog([{ ...demo, label: longLabel, repo: longRepo }, { ...second, label: 'Second' }]));
    host.readIssues.mockResolvedValue(pageAt([issue(42, { title: 'x'.repeat(400), url: `https://github.com/${longRepo}/issues/42`, labels: ['a', 'b', 'c', 'd', 'e', 'f'],
      labelDetails: ['#00ff00', '#0d1117', '#808080', '#ffff00', '#0000ff', '#123456'].map((color, index) => ({ name: `label-${index}`, color })) })], { repo: longRepo }));
    const { renderer } = await render();
    const work = renderer.root.findByProps({ testID: 'orbi-work' });
    expect(text(renderer)).toContain(`Repository: ${longLabel} (${longRepo})`);
    expect(text(renderer)).toContain('x'.repeat(400));
    expect(renderer.root.findByProps({ testID: 'orbi-work-issues-heading' }).props.accessibilityRole).toBe('header');
    const repositories = renderer.root.findByProps({ testID: 'orbi-repositories' });
    expect(repositories.props.style).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
    for (const control of [work, repositories].flatMap(section => section.findAll(node => node.type === ('Pressable' as any)))) {
      const style = typeof control.props.style === 'function' ? control.props.style({ pressed: false }) : control.props.style;
      expect(style).toMatchObject({ minHeight: 44 });
    }
    const inspect = row(renderer, 42).findByProps({ accessibilityLabel: 'Inspect issue 42' });
    const actionRow = inspect.parent?.parent;
    expect(actionRow?.props.style).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
    for (const number of [42]) {
      const issueRow = row(renderer, number);
      expect(JSON.stringify(issueRow.props.style)).not.toMatch(/"width"|"height"/);
      for (const textNode of issueRow.findAllByType('Text' as any)) {
        expect(textNode.props.numberOfLines).toBeUndefined();
        expect(textNode.props.allowFontScaling).not.toBe(false);
      }
    }
    for (const label of ['Inspect issue 42', `Open ${longRepo} issue 42 on GitHub`, 'Refresh issues', 'View services',
      'Browse open issues', 'Browse closed issues', 'Browse all issues', 'All labels', 'Filter by label ai-ready']) {
      expect(renderer.root.findAllByProps({ accessibilityLabel: label }).length).toBeGreaterThanOrEqual(1);
    }
  });

  it('makes Work actions look like buttons while GitHub labels stay static chips', async () => {
    host.readInventory.mockResolvedValue(hostA);
    host.readCatalog.mockResolvedValue(catalog([demo, second]));
    host.readIssues.mockResolvedValue(pageAt([issue(42, {
      labels: ['ai-ready'], labelDetails: [{ name: 'ai-ready', color: '#00ff00' }],
    })]));
    const { renderer } = await render();
    const colors = props().theme.colors;
    const control = (name: string) => renderer.root.findByProps({ accessibilityLabel: name });
    const controlStyle = (name: string) => control(name).props.style({ pressed: false });
    expect(control('Inspect issue 42').props.accessibilityRole).toBe('button');
    expect(control('Inspect issue 42').findAllByType('Text' as any).map(node => node.children.join(''))).toEqual(['Inspect issue']);
    expect(controlStyle('Inspect issue 42')).toMatchObject({ minHeight: 44, minWidth: 44, backgroundColor: colors.surface1, borderColor: colors.border });
    expect(control('Inspect issue 42').findByType('Text' as any).props.style.color).toBe(colors.foreground);
    expect(control('Browse open issues').props.accessibilityState).toEqual({ selected: true, disabled: false, busy: false });
    expect(controlStyle('Browse open issues')).toMatchObject({ backgroundColor: colors.surface2, borderColor: colors.accent });
    expect(control('Browse closed issues').props.accessibilityState).toEqual({ selected: false, disabled: false, busy: false });
    expect(controlStyle('Browse closed issues')).toMatchObject({ backgroundColor: colors.surface1, borderColor: colors.border });
    expect(control('All labels').props.accessibilityState.selected).toBe(true);
    expect(control('Filter by label ai-ready').props.accessibilityState.selected).toBe(false);
    expect(control('Select Demo').props.accessibilityState.selected).toBe(true);
    expect(controlStyle('Select Demo')).toMatchObject({ backgroundColor: colors.surface2, borderColor: colors.accent });
    expect(control('Select Second').props.accessibilityState.selected).toBe(false);
    // Only the separate View services action is a button; the health summary is text.
    expect(control('View services').props.accessibilityRole).toBe('button');
    expect(controlStyle('View services')).toMatchObject({ minHeight: 44, backgroundColor: colors.surface1 });
    const health = renderer.root.findByProps({ testID: 'orbi-work-health' });
    expect(health.props.accessibilityRole).toBeUndefined();
    expect(health.findAll(node => node.type === ('Pressable' as any))).toHaveLength(0);
    for (const tab of navLabels) expect(control(tab).props.accessibilityRole).toBe('button');
    expect(control('Open Home').props.accessibilityState).toMatchObject({ selected: true });
    expect(controlStyle('Open Home')).toMatchObject({ minHeight: 44, backgroundColor: colors.surface2, borderColor: colors.accent });
    expect(control('Open Services').props.accessibilityState).toMatchObject({ selected: false });
    expect(controlStyle('Open Services')).toMatchObject({ backgroundColor: colors.surface1, borderColor: colors.border });
    // GitHub labels keep their literal fill and are not buttons.
    const chips = renderer.root.findAll(node => node.props.testID === 'orbi-label-chip');
    expect(chips.map(chip => chip.findByType('Text' as any).children.join(''))).toEqual(['ai-ready']);
    expect(chips[0].props.style.backgroundColor).toBe('#00ff00');
    for (const chip of chips) {
      expect(chip.props.accessibilityRole).toBeUndefined();
      expect(chip.findAll(node => node.props.accessibilityRole === 'button')).toHaveLength(0);
      expect(chip.findAll(node => node.type === ('Pressable' as any))).toHaveLength(0);
    }
    const link = row(renderer, 42).findAll(node => node.type === ('ExternalLink' as any));
    expect(link).toHaveLength(1);
    expect(link[0].props.accessibilityRole).toBe('link');
    for (const testID of ['orbi-work-health', 'orbi-work-issues-status']) {
      expect(renderer.root.findByProps({ testID }).props.accessibilityRole).not.toBe('button');
    }
  });

  it('follows a light phone theme for the same Work actions', async () => {
    const light = { colors: {
      surface0: '#ffffff', surface1: '#f4f5f7', surface2: '#e6e8ec', border: '#c9ccd2', foreground: '#111318',
      foregroundMuted: '#585c66', accent: '#1d4ed8', accentForeground: '#ffffff',
      statusSuccess: '#157f4b', statusWarning: '#9a6100', statusDanger: '#b3261e',
    } } as PluginScreenProps['theme'];
    const { renderer } = await render({}, light);
    const control = (name: string) => renderer.root.findByProps({ accessibilityLabel: name });
    expect(control('Inspect issue 42').props.style({ pressed: false }))
      .toMatchObject({ backgroundColor: light.colors.surface1, borderColor: light.colors.border });
    expect(control('Browse open issues').props.style({ pressed: false }))
      .toMatchObject({ backgroundColor: light.colors.surface2, borderColor: light.colors.accent });
    expect(control('Inspect issue 42').findByType('Text' as any).props.style.color).toBe(light.colors.foreground);
    for (const name of ['Inspect issue 42', 'Refresh issues', 'View services', 'Open Services']) {
      expect(control(name).findByType('Text' as any).props.style.color).toBe(light.colors.foreground);
    }
  });

  it('disables and labels Refresh issues while a read is in flight so no second read starts', async () => {
    const { renderer } = await render();
    let finish!: (value: unknown) => void;
    host.readIssues.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const refresh = () => renderer.root.findByProps({ accessibilityLabel: 'Refresh issues' });
    await act(async () => { refresh().props.onPress(); await vi.advanceTimersByTimeAsync(2); });
    const reads = host.readIssues.mock.calls.length;
    expect(refresh().props.disabled).toBe(true);
    expect(refresh().props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(refresh().findByType('Text' as any).children.join('')).toBe('Refreshing');
    expect(refresh().props.style({ pressed: false }).opacity).toBeLessThan(0.7);
    await act(async () => { refresh().props.onPress(); await vi.advanceTimersByTimeAsync(2); });
    expect(host.readIssues.mock.calls.length).toBe(reads);
    await act(async () => { finish(pageAt([issue(42)])); });
    await settle();
    expect(refresh().props.disabled).toBe(false);
    expect(refresh().findByType('Text' as any).children.join('')).toBe('Refresh issues');
  });

  it('makes every remaining Work control a labelled 44x44 button instead of a bare word', async () => {
    host.readInventory.mockResolvedValue(hostA);
    host.readCatalog.mockResolvedValue(catalog([demo]));
    const { renderer, press } = await render();
    const colors = props().theme.colors;
    const control = (name: string) => renderer.root.findByProps({ accessibilityLabel: name });
    const controlStyle = (name: string) => control(name).props.style({ pressed: false });
    expect(control('Open Home').props.accessibilityRole).toBe('button');
    expect(control('Open Home').props.accessibilityState).toMatchObject({ selected: true });
    expect(controlStyle('Open Home')).toMatchObject({ minHeight: 44, minWidth: 44, backgroundColor: colors.surface2, borderColor: colors.accent });
    expect(control('Open Services').props.accessibilityState).toMatchObject({ selected: false });
    expect(controlStyle('Open Services')).toMatchObject({ minHeight: 44, backgroundColor: colors.surface1, borderColor: colors.border });
    await press('Configured repositories');
    expect(control('Hide details for Demo').props.accessibilityRole).toBe('button');
    expect(control('Hide details for Demo').props.accessibilityState).toMatchObject({ expanded: true, selected: true });
    expect(controlStyle('Hide details for Demo')).toMatchObject({ minHeight: 44, minWidth: 44, backgroundColor: colors.surface2, borderColor: colors.accent });
    expect(control('Active work for Demo').props.accessibilityRole).toBe('button');
    expect(controlStyle('Active work for Demo')).toMatchObject({ minHeight: 44, minWidth: 44, backgroundColor: colors.surface1, borderColor: colors.border });
    expect(controlStyle('Refresh')).toMatchObject({ minHeight: 44, minWidth: 44 });
    expect(control('Refresh').props.accessibilityRole).toBe('button');
    expect(control('Inspect shortcut').props.accessibilityRole).toBe('button');
    expect(controlStyle('Inspect shortcut')).toMatchObject({ minHeight: 44, minWidth: 44 });
  });
});
