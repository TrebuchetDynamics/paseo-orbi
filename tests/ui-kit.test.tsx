import './helpers/host';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Text, TextInput } from 'react-native';
import { expect, it, vi } from 'vitest';
import { ActionButton } from '../client/action-button';
import { Chip, ListRow, SectionHeader, SegmentedControl, Sheet, StatusDot } from '../client/ui';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: { accent: 'blue', accentForeground: 'white', foregroundMuted: 'gray', surface1: 'silver', surface2: 'tan', border: 'black' } } as any;
function render(node: React.ReactElement) {
  let tree!: ReactTestRenderer;
  act(() => { tree = create(node); });
  return tree.root;
}

it('keeps the header action quiet without losing the target or the count', () => {
  const header = render(<SectionHeader theme={theme} title="Runs" count={0} action={{ label: 'See all', onPress: vi.fn() }} />);
  expect(header.findAllByType(Text).map(t => t.children.join('')).join(' ')).toContain('0');
  const button = header.findByProps({ accessibilityRole: 'button' });
  expect(button.props.style({ pressed: false })).toMatchObject({ borderWidth: 0, minHeight: 44 });
  expect(button.props.style({ pressed: false }).backgroundColor).toBeUndefined();
  expect(button.findByType(Text).props.style.color).toBe('blue');
  const primary = render(<ActionButton theme={theme} variant="primary" label="Save" accessibilityName="Save" onPress={vi.fn()} />);
  expect(primary.findByProps({ accessibilityRole: 'button' }).props.style({ pressed: false }).backgroundColor).toBe('blue');
  expect(primary.findByType(Text).props.style.color).toBe('white');
});

it('keeps chips, overflow, dot and metadata inside the full row target', () => {
  const root = render(<ListRow theme={theme} testID="build" title="Build" meta="#42" trailing="2m" tone="running"
    labels={['Queue', 'Ops', 'More']} onPress={vi.fn()} />);
  const row = root.findByProps({ testID: 'build', accessibilityRole: 'button' });
  expect(row.props.style({ pressed: true })).toMatchObject({ minHeight: 56, backgroundColor: 'silver', alignSelf: 'stretch' });
  expect(row.findAllByType(Chip)).toHaveLength(2);
  expect(row.findAllByType(Text).map(t => t.children.join(''))).toEqual(['Build', '#42', 'Queue', 'Ops', '+1', '2m']);
  expect(row.findByType(StatusDot).findByType('View' as any).props.style).toMatchObject({ width: 8, height: 8, borderRadius: 4, backgroundColor: 'blue' });
});

it('filters 14 repositories and dismisses the sheet on selection', () => {
  const change = vi.fn(), press = vi.fn();
  const items = Array.from({ length: 14 }, (_, i) => ({ id: `${i}`, title: `${i < 2 ? 'Forge' : 'Repo'} ${i}`, onPress: press }));
  const root = render(<Sheet theme={theme} title="Repositories" open onOpenChange={change} searchable items={items} />);
  expect(root.findAllByType(ListRow)).toHaveLength(14);
  act(() => root.findByType(TextInput).props.onChangeText('forge'));
  expect(root.findAllByType(ListRow).map(row => row.props.title)).toEqual(['Forge 0', 'Forge 1']);
  act(() => root.findAllByProps({ accessibilityRole: 'button' })[1].props.onPress());
  expect(press).toHaveBeenCalledOnce();
  expect(change).toHaveBeenCalledWith(false);
});

it('exposes equal tabs and announces selection', () => {
  const select = vi.fn();
  const root = render(<SegmentedControl theme={theme} options={['All', 'Open', 'Done']} value="Open" onChange={select} />);
  const tabs = root.findAllByProps({ accessibilityRole: 'tab' });
  expect(tabs.map(t => t.props.accessibilityState.selected)).toEqual([false, true, false]);
  expect(tabs[1].props.style).toMatchObject({ flex: 1, height: 44, backgroundColor: 'tan' });
  tabs[2].props.onPress(); expect(select).toHaveBeenCalledWith('Done');
});
