import { useState, type ComponentProps, type ReactNode } from 'react';
import { FlatList, Modal, TextInput } from '@getpaseo/plugin/client/ui';
import { Pressable, Text, View, type TextInputProps } from 'react-native';
import type { Problem } from '../shared/common';
import type { InventoryProblem } from '../shared/services';
import { freshnessText, problemText } from '../shared/copy';
import { ActionButton } from './action-button';
import type { Claim } from './observation';

type ButtonProps = ComponentProps<typeof ActionButton>;
type Themed = Pick<ButtonProps, 'theme'>;

export function relativeTime(iso: string | null) {
  if (!iso) return null;
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(minutes) || minutes < 0) return null;
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ago`;
  const days = Math.floor(minutes / 1440);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

type HeaderProps = Themed & {
  title: string; headingID?: string; count?: number; status?: string;
  claim?: Pick<Claim, 'state' | 'reach'>; observedAt?: string | null; problems?: Problem[];
  action?: Pick<ButtonProps, 'onPress' | 'disabled' | 'busy'> & { label: string; accessibilityName?: string };
};

export function SectionHeader({ theme, title, headingID, count, status, claim, observedAt, problems, action }: HeaderProps) {
  const { foreground, foregroundMuted } = theme.colors;
  const showAge = claim && (!claim.reach || ['stale', 'partial', 'unavailable'].includes(claim.state));
  const detail = status ?? (claim && freshnessText(claim, showAge ? relativeTime(observedAt ?? null) : null));
  return <View style={{ gap: 4 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}>
      <Text testID={headingID} accessibilityRole="header" style={{ color: foreground, fontWeight: '600', flexShrink: 1 }}>{title}</Text>
      {count !== undefined && <Text style={{ color: foregroundMuted }}>{count}</Text>}
      {detail && detail !== 'Current' && !problems?.length
        ? <Text style={{ color: status ? foreground : foregroundMuted, flex: 1 }}>{detail}</Text>
        : action && <View style={{ flex: 1 }} />}
      {action && <ActionButton theme={theme} variant="quiet" {...action} accessibilityName={action.accessibilityName ?? action.label} />}
    </View>
    {problems?.map((problem, index) => <Text key={index} accessibilityRole="alert" style={{ color: foreground }}>{problemText(problem)}</Text>)}
  </View>;
}

export function Section({ onRefresh, refreshName, refreshDisabled, refreshing, children, ...header }: Omit<HeaderProps, 'action'> & Required<Pick<HeaderProps, 'claim' | 'observedAt'>> & {
  refreshName?: string; refreshDisabled?: boolean; onRefresh?: () => void; refreshing?: boolean; children: ReactNode;
}) {
  return <View style={{ gap: 8 }}>
    <SectionHeader {...header} action={onRefresh && { label: 'Refresh', accessibilityName: refreshName ?? `Refresh ${header.title}`,
      disabled: refreshDisabled, busy: refreshing, onPress: onRefresh }} />
    {children}
  </View>;
}

type Badge = { text: string; tone: 'attention' | 'running' | 'waiting' | 'ok' | 'muted' };
function toneColor({ colors }: Themed['theme'], tone: Badge['tone']) {
  return { attention: colors.statusDanger, running: colors.accent, waiting: colors.statusWarning,
    ok: colors.statusSuccess, muted: colors.foregroundMuted }[tone];
}
export function StatusBadge({ theme, text, tone }: Themed & Badge) {
  return <Text style={{ color: toneColor(theme, tone), fontWeight: '600', flexShrink: 1 }}>{text}</Text>;
}

export function StatusDot({ theme, tone }: Themed & Pick<Badge, 'tone'>) {
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: toneColor(theme, tone) }} />;
}

export function Chip({ theme, label }: Themed & { label: string }) {
  return <Text numberOfLines={1} style={{ backgroundColor: theme.colors.surface2, color: theme.colors.foreground,
    fontSize: 12, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8, flexShrink: 1 }}>{label}</Text>;
}

type ListItem = Pick<ButtonProps, 'onPress' | 'testID' | 'disabled'> & {
  title: string; meta?: string; secondMeta?: string; trailing?: string; tone?: Badge['tone']; labels?: string[];
};
export function ListRow({ theme, title, meta, secondMeta, trailing, tone = 'muted', labels = [], onPress, testID, disabled, divider }: Themed & ListItem & { divider?: boolean }) {
  const { colors } = theme;
  return <Pressable testID={testID} accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }} onPress={disabled ? undefined : onPress}
    accessibilityLabel={[title, meta, secondMeta, ...labels, trailing].filter(Boolean).join(', ')}
    style={({ pressed }) => ({ alignSelf: 'stretch', opacity: disabled ? 0.5 : 1, flexDirection: 'row', alignItems: 'center', minHeight: 56, minWidth: 44,
      gap: 10, paddingVertical: 8, backgroundColor: pressed ? colors.surface1 : undefined })}>
    {divider && <View style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 1, backgroundColor: colors.border }} />}
    <StatusDot theme={theme} tone={tone} />
    <View style={{ flex: 1, gap: 3 }}>
      <Text numberOfLines={2} style={{ color: colors.foreground, fontWeight: '600' }}>{title}</Text>
      {meta && <Text numberOfLines={1} style={{ color: colors.foregroundMuted }}>{meta}</Text>}
      {secondMeta && <Text numberOfLines={1} style={{ color: colors.foregroundMuted }}>{secondMeta}</Text>}
      {labels.length > 0 && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        {labels.slice(0, 2).map(label => <Chip key={label} theme={theme} label={label} />)}
        {labels.length > 2 && <Text style={{ color: colors.foregroundMuted }}>{`+${labels.length - 2}`}</Text>}
      </View>}
    </View>
    {trailing && <Text numberOfLines={1} style={{ color: colors.foregroundMuted }}>{trailing}</Text>}
  </Pressable>;
}

export function SegmentedControl({ theme, options, value, onChange }: Themed & {
  options: string[]; value: string; onChange: (option: string) => void;
}) {
  return <View accessibilityRole="tablist" style={{ flexDirection: 'row' }}>
    {options.map(option => <Pressable key={option} accessibilityRole="tab" accessibilityLabel={option} accessibilityState={{ selected: value === option }}
      onPress={() => onChange(option)} style={{ flex: 1, height: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center',
        borderRadius: 8, backgroundColor: value === option ? theme.colors.surface2 : undefined }}>
      <Text numberOfLines={1} style={{ color: theme.colors.foreground }}>{option}</Text>
    </Pressable>)}
  </View>;
}

export function Sheet({ theme, title, open, onOpenChange, searchable, items }: Themed & {
  title: string; open: boolean; onOpenChange: (open: boolean) => void; searchable?: boolean; items: (ListItem & { id: string })[];
}) {
  const [query, setQuery] = useState('');
  function changeOpen(next: boolean) {
    if (!next) setQuery('');
    onOpenChange(next);
  }
  const term = searchable && query.trim().toLowerCase();
  const rows = term ? items.filter(item => item.title.toLowerCase().includes(term)) : items;
  return <Modal title={title} open={open} onOpenChange={changeOpen}>
    <Modal.Content scrollable={false} contentContainerStyle={{ padding: 12, gap: 8 }}>
      {searchable && <LabeledInput theme={theme} label="Search" value={query} onChangeText={setQuery} />}
      <FlatList style={{ flex: 1, minHeight: 0 }} data={rows} keyExtractor={item => item.id} keyboardShouldPersistTaps="handled"
        renderItem={({ item, index }) => <ListRow theme={theme} {...item} divider={index > 0}
          onPress={() => { item.onPress(); changeOpen(false); }} />} />
    </Modal.Content>
  </Modal>;
}

export function Row({ theme, title, meta, badge, ...press }: Pick<ButtonProps, 'theme' | 'onPress' | 'selected' | 'expanded' | 'disabled' | 'busy'> & {
  title: string; meta: string; badge?: Badge;
}) {
  return <ActionButton theme={theme} {...press} accessibilityName={[title, meta, badge?.text].filter(Boolean).join(', ')}
    style={{ alignSelf: 'stretch', gap: 8, paddingVertical: 6 }}>
    <View style={{ flex: 1 }}>
      <Text style={{ color: theme.colors.foreground }}>{title}</Text>
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted }}>{meta}</Text>
    </View>
    {badge && <StatusBadge theme={theme} {...badge} />}
  </ActionButton>;
}

export function LabeledInput({ theme, label, style, ...input }: Themed & TextInputProps & { label: string }) {
  const { foreground, border } = theme.colors;
  return <View style={{ gap: 4 }}>
    <Text style={{ color: foreground }}>{label}</Text>
    <TextInput {...input} accessibilityLabel={label} style={[{ color: foreground, borderColor: border, borderWidth: 1, minHeight: 44, paddingHorizontal: 8 }, style]} />
  </View>;
}

export function Disclosure({ theme, label, quiet, initiallyExpanded = false, children }: Themed & { label: string; quiet?: boolean; initiallyExpanded?: boolean; children: ReactNode }) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const action = quiet ? label : `${expanded ? 'Hide' : 'Show'} ${label}`;
  return <View style={{ gap: 8 }}>
    <ActionButton theme={theme} variant={quiet ? 'quiet' : 'secondary'} label={action} accessibilityName={action} expanded={expanded} onPress={() => setExpanded(value => !value)} />
    {expanded && children}
  </View>;
}

export function ProblemDiagnostics({ theme, problems, rawOnly }: Themed & { rawOnly?: boolean; problems?: (Problem | InventoryProblem)[] }) {
  if (!problems?.length) return null;
  const text = { color: theme.colors.foreground };
  const raw = <Text style={text}>{problems.map(p => `${p.source}: ${p.code}`).join('; ')}</Text>;
  if (rawOnly) return raw;
  return <>
    <Text accessibilityRole="alert" style={text}>{[...new Set(problems.map(problemText))].join(' ')}</Text>
    <Disclosure theme={theme} label="diagnostics">{raw}</Disclosure>
  </>;
}
