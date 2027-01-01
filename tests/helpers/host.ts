import { vi } from 'vitest';
const state = vi.hoisted(() => ({
  listSessions: vi.fn().mockResolvedValue({ sessions: [], choices: [] }), startSession: vi.fn(), searchIssues: vi.fn(), readOverview: vi.fn(), readBoard: vi.fn(), readWork: vi.fn(), milestones: vi.fn(), candidates: vi.fn(), readAccount: vi.fn().mockRejectedValue(new Error('unavailable')),
  readAttention: vi.fn().mockRejectedValue(new Error('fixture_unavailable')), readBlockers: vi.fn(), readBlocker: vi.fn(), readRuns: vi.fn().mockRejectedValue(new Error('fixture_unavailable')), readRun: vi.fn(), openExternalUrl: vi.fn().mockResolvedValue(undefined), readCatalog: vi.fn(), readConfig: vi.fn().mockRejectedValue(new Error('fixture_unavailable')), readFleet: vi.fn().mockRejectedValue(new Error('fixture_unavailable')), readIssues: vi.fn().mockResolvedValue({ state: 'unavailable', observedAt: '2026-11-19T18:00:00.000Z', lastSuccessfulAt: null, data: null, problems: [] }), readIssue: vi.fn(), createIssue: vi.fn(), relabel: vi.fn(), command: vi.fn(), answer: vi.fn(), explain: vi.fn().mockRejectedValue(new Error('unavailable')), readShortcut: vi.fn(), readInventory: vi.fn().mockResolvedValue({ state: 'off', observedAt: null, sources: [], groups: [], problems: [] }), jobs: vi.fn().mockResolvedValue([]), suggest: vi.fn(), suggestions: vi.fn().mockResolvedValue(null), readControl: vi.fn(), hosts: [{ serverId: 'host-a', label: 'Host A', status: 'online' }],
  listeners: new Set<(state: string) => void>(),
}));
export const host = state;
vi.mock('@getpaseo/plugin/client', () => ({ useRpc: (contract: { name: string }) => contract.name === 'sessions.list' ? state.listSessions : contract.name === 'sessions.start' ? state.startSession : contract.name === 'home.overview' ? state.readOverview : contract.name === 'deployments.milestones' ? state.milestones : contract.name === 'deployments.candidates' ? state.candidates : contract.name === 'github.account' ? state.readAccount : contract.name === 'attention.list' ? state.readAttention : contract.name === 'blockers.list' ? state.readBlockers : contract.name === 'blockers.read' ? state.readBlocker : contract.name === 'runs.list' ? state.readRuns : contract.name === 'runs.read' ? state.readRun : contract.name === 'deployments.config' ? state.readConfig : contract.name === 'fleet.read' ? state.readFleet : contract.name === 'issues.suggest' ? state.suggest : contract.name === 'issues.suggestions' ? state.suggestions : contract.name === 'issues.search' ? state.searchIssues : contract.name === 'issues.list' ? state.readIssues : contract.name === 'issues.explain' ? state.explain : contract.name === 'issues.command' ? state.command : contract.name === 'issues.answer' ? state.answer : contract.name === 'issues.create' ? state.createIssue : contract.name === 'issues.relabel' ? state.relabel : contract.name === 'issues.get' ? state.readIssue : contract.name === 'services.board' ? state.readBoard : contract.name === 'services.work' ? state.readWork : contract.name === 'services.inventory' ? state.readInventory : contract.name === 'jobs.list' ? state.jobs : contract.name === 'deployments.act' ? state.readControl : contract.name === 'workspace.shortcut' ? state.readShortcut : state.readCatalog, useHosts: () => state.hosts }));
vi.mock('@getpaseo/plugin/client/ui', async () => {
  const { createElement } = await import('react');
  return {
    SidebarRow: 'SidebarRow',
    Modal: Object.assign(({ open, children, ...props }: import('@getpaseo/plugin/client/ui').ModalProps) =>
      open ? createElement('Modal', props, children) : null, { Content: 'Modal.Content' }),
    TextInput: 'TextInput',
    FlatList: <T>({ data, renderItem }: { data: T[]; renderItem: (info: { item: T; index: number }) => import('react').ReactNode }) =>
      createElement('FlatList', null, ...data.map((item, index) => renderItem({ item, index }))),
    // Host component seam: documented link semantics and opener/onError contract.
    ExternalLink: ({ href, children, onError, ...props }: import('@getpaseo/plugin/client/ui').ExternalLinkProps) => createElement('ExternalLink', {
      ...props, href, accessibilityRole: 'link', onPress: async () => {
        try { await state.openExternalUrl(href); }
        catch (error) { if (onError) onError(error); else console.error(error); }
      },
    }, children),
  };
});
vi.mock('react-native', () => ({
  Linking: { openURL: vi.fn().mockResolvedValue(undefined) }, View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
  AppState: { currentState: 'active', addEventListener: (_: string, callback: (state: string) => void) => {
    state.listeners.add(callback); return { remove: () => state.listeners.delete(callback) };
  } },
}));
