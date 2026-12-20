import { useState, type ComponentProps, type ReactNode } from 'react';
import { Text, TextInput, View, type TextInputProps } from 'react-native';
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

export function Section({ theme, title, headingID, status, claim, observedAt, onRefresh, refreshName, refreshDisabled, refreshing, children }: Themed & {
  title: string; claim: Pick<Claim, 'state' | 'reach'>; observedAt: string | null;
  headingID?: string; status?: string; refreshName?: string; refreshDisabled?: boolean;
  onRefresh?: () => void; refreshing?: boolean; children: ReactNode;
}) {
  return <View style={{ gap: 8 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Text testID={headingID} accessibilityRole="header" style={{ color: theme.colors.foreground, fontWeight: '600', flexShrink: 1 }}>{title}</Text>
      <Text style={{ color: status ? theme.colors.foreground : theme.colors.foregroundMuted, flex: 1, minWidth: 84 }}>{status ?? freshnessText(claim, relativeTime(observedAt))}</Text>
      {onRefresh && <ActionButton theme={theme} label="Refresh" accessibilityName={refreshName ?? `Refresh ${title}`} disabled={refreshDisabled} busy={refreshing} onPress={onRefresh} />}
    </View>
    {children}
  </View>;
}

type Badge = { text: string; tone: 'attention' | 'running' | 'waiting' | 'ok' | 'muted' };
export function StatusBadge({ theme: { colors }, text, tone }: Themed & Badge) {
  const ink = { attention: colors.statusDanger, running: colors.accent, waiting: colors.statusWarning,
    ok: colors.statusSuccess, muted: colors.foregroundMuted };
  return <Text style={{ color: ink[tone], fontWeight: '600', flexShrink: 1 }}>{text}</Text>;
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

export function Disclosure({ theme, label, initiallyExpanded = false, children }: Themed & { label: string; initiallyExpanded?: boolean; children: ReactNode }) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const action = `${expanded ? 'Hide' : 'Show'} ${label}`;
  return <View style={{ gap: 8 }}>
    <ActionButton theme={theme} label={action} accessibilityName={action} expanded={expanded} onPress={() => setExpanded(value => !value)} />
    {expanded && children}
  </View>;
}

export function ProblemDiagnostics({ theme, problems }: Themed & { problems?: (Problem | InventoryProblem)[] }) {
  if (!problems?.length) return null;
  const text = { color: theme.colors.foreground };
  return <>
    <Text accessibilityRole="alert" style={text}>{[...new Set(problems.map(problemText))].join(' ')}</Text>
    <Disclosure theme={theme} label="diagnostics">
      <Text style={text}>{problems.map(p => `${p.source}: ${p.code}`).join('; ')}</Text>
    </Disclosure>
  </>;
}
