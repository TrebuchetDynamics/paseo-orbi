import './helpers/host';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Text, TextInput } from 'react-native';
import { expect, it, vi } from 'vitest';
import { Disclosure, LabeledInput, ListRow, Row, Section, SectionHeader, StatusBadge } from '../client/ui';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: { accent: 'blue', foreground: 'black', foregroundMuted: 'gray', statusWarning: 'orange', statusDanger: 'red', statusSuccess: 'green' } } as any;
function render(node: React.ReactElement) {
  let tree!: ReactTestRenderer;
  act(() => { tree = create(node); });
  return tree.root;
}

it('groups freshness, title and busy refresh above the section body', () => {
  const refresh = vi.fn();
  const root = render(<Section theme={theme} title="Waiting" claim={{ state: 'partial', reach: true }}
    observedAt={new Date(Date.now() - 120000).toISOString()} refreshing onRefresh={refresh}><Text>Body</Text></Section>);
  const [header, body] = root.findByType('View' as any).children as import('react-test-renderer').ReactTestInstance[];
  expect(header.type).toBe(SectionHeader);
  expect(header.findByProps({ accessibilityRole: 'header' }).parent!.props.style.flexDirection).toBe('row');
  expect(header.findAllByType(Text).map(t => t.children.join(''))).toEqual(['Waiting', 'Partial · Updated 2 min ago', 'Refresh']);
  expect(body.children).toEqual(['Body']);
  const button = header.findByProps({ accessibilityRole: 'button' });
  expect(button.props.style({ pressed: false })).toMatchObject({ minWidth: 44, minHeight: 44 });
  expect(button.props.accessibilityState.busy).toBe(true);
  button.props.onPress(); expect(refresh).not.toHaveBeenCalled();
});

it('toggles disclosure content, label and expanded state together', () => {
  const root = render(<Disclosure theme={theme} label="diagnostics"><Text>Details</Text></Disclosure>);
  for (const expanded of [false, true, false]) {
    const label = `${expanded ? 'Hide' : 'Show'} diagnostics`;
    const button = root.findByProps({ accessibilityLabel: label });
    expect(button.findByType(Text).children).toEqual([label]);
    expect(button.props.accessibilityState.expanded).toBe(expanded);
    expect(root.findAllByProps({ children: 'Details' })).toHaveLength(Number(expanded));
    act(() => button.props.onPress());
  }
});

it('places a visible label before the named input', () => {
  const root = render(<LabeledInput theme={theme} label="Search" value="" onChangeText={vi.fn()} />);
  expect(root.findByType(Text).children).toEqual(['Search']);
  expect(root.findByType(Text).parent!.children).toEqual([root.findByType(Text), root.findByType(TextInput)]);
  expect(root.findByType(TextInput).props.accessibilityLabel).toBe('Search');
});

it('keeps row selection, disabled presses, one meta line and a readable badge', () => {
  const press = vi.fn();
  const root = render(<Row theme={theme} title="Build" meta="#42" selected disabled onPress={press} badge={{ text: 'Blocked', tone: 'attention' }} />);
  const button = root.findByProps({ accessibilityRole: 'button' });
  expect(button.props.accessibilityState).toMatchObject({ selected: true, disabled: true });
  expect(button.props.style({ pressed: false }).minHeight).toBe(44);
  button.props.onPress(); expect(press).not.toHaveBeenCalled();
  expect(button.findAllByType(Text).map(t => t.children.join(''))).toEqual(['Build', '#42', 'Blocked']);
  expect(button.findByProps({ children: '#42' }).props.numberOfLines).toBe(1);
  expect(root.findByType(StatusBadge).findByType(Text).props.style.color).toBe(theme.colors.statusDanger);
});

it('keeps fresh headings quiet and explains stale or failing readings', () => {
  const section = (state: 'available' | 'stale' | 'unavailable', status?: string) => {
    const observedAt = new Date(Date.now() - (state === 'stale' ? 720000 : 0)).toISOString();
    return render(<Section theme={theme} title="Running" status={status} claim={{ state, reach: true }} observedAt={observedAt}
      problems={state === 'unavailable' ? [{ source: 'systemd', code: 'process_limit' }] : []}><Text>Body</Text></Section>)
      .findAllByType(Text).map(t => t.children.join(''));
  };
  expect(section('available')).toEqual(['Running', 'Body']);
  expect(section('available', 'Current')).toEqual(['Running', 'Body']);
  expect(section('stale')).toEqual(['Running', 'Stale · Updated 12 min ago', 'Body']);
  expect(section('unavailable')).toEqual(['Running', 'The host is busy. Retrying shortly.', 'Body']);
});

it('keeps the model visible and accessible below a long issue title', () => {
  const root = render(<ListRow theme={theme} title="Project · Running" meta="#42 Issue" secondMeta="astra · high" trailing="7 need you" onPress={vi.fn()} />);
  expect(root.findByProps({ accessibilityRole: 'button' }).props.accessibilityLabel).toBe('Project · Running, #42 Issue, astra · high, 7 need you');
  expect(root.findAllByType(Text).slice(1, 3).map(line => line.props.numberOfLines)).toEqual([1, 1]);
});
