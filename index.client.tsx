import type { PluginClientContext } from '@getpaseo/plugin/client';
import { routeTitle, routes, Shell, Sidebar } from './client/shell';

export default function contribute(client: PluginClientContext) {
  const removers = routes.map(route => client.addScreen({
    id: route, title: params => routeTitle(route, params.issue),
    Component: props => <Shell {...props} route={route} openScreen={input => client.openScreen(input)} />,
  }));
  removers.push(client.addSidebarHeaderItem({ id: 'orbi', title: 'Orbi', Component: Sidebar }));
  for (const { id, title, icon, screenId } of [
    { id: 'open-home', title: 'Open Orbi Home', icon: 'LayoutDashboard', screenId: 'fleet' },
    { id: 'open-issues', title: 'Open Orbi Issues', icon: 'CircleDot', screenId: 'issues' },
    { id: 'open-services', title: 'Open Orbi Services', icon: 'Server', screenId: 'services' },
  ] as const) {
    removers.push(client.addCommandCenterItem({
      id, title, icon, context: 'global', keywords: ['orbi'],
      onSelect: ({ openScreen }) => openScreen({ screenId }),
    }));
  }
  return () => { for (const remove of removers) remove(); };
}
