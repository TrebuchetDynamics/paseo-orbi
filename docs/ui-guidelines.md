# Orbi screen guidelines

## Services board

Keep **Services** first, then **Issues**. Render one `ListRow` per service from
`services.board` without waiting for work or GitHub. Pair the repository label
with its state word. Use `meta` for the running issue or known queue count,
`secondMeta` for setup or model and thinking level, and `trailing` for decisions.
Truncate the issue independently so the model stays visible. Hide only the count
whose source is partial or unavailable. Keep **Refresh** quiet and group host
actions behind one secondary **Host** button. Put **Needs you** below the rows,
then the **Recently merged** disclosure and the GitHub account line.

## 4. Plain language

Use `shared/copy.ts` for label roles, stages, failures, actions, explanations,
decision classes and freshness. Say what happened and what the operator can do.
For example: “The model provider account is out of funds. Top up the model
provider account.” Keep raw codes inside a Diagnostics `Disclosure`. Put general
disclaimers in the operator guide. Keep a warning on screen only when it changes
what the operator can do, such as “Actions are hidden until services are read again.”

## 5. One status in one place

Use `Section` from `client/ui.tsx` for a heading and body, or `SectionHeader`
for a standalone title with optional `count` and `action={{ label, onPress }}`.
The trailing action (including Refresh) is quiet. Pass the observation claim
and `observedAt`: fresh results need no “Current” or update time. Keep the
relative age for stale or failing reads. Pass `problems` to show `problemText`
instead of a generic status. Do not repeat problems in the body.

## 6. Controls and lists

Use only `theme.colors` for colors. Give every action at least 44 × 44 px.

- `ActionButton`: reserve filled `primary` for the main action. Use `secondary`
  for alternatives, `quiet` for low-emphasis actions and `danger` for destructive ones.
- Prefer `ListRow` over `Row` in dense lists. The whole borderless row is a
  single target at least 56 px high. Pass `divider={index > 0}` for a 1 px
  separator, a two-line `title`, one-line `meta` and optional `trailing` time.
  `labels` renders two inline `Chip`s at most, then `+N`. Chips are not buttons.
- Pair the leading 8 px `StatusDot` with text. Set `tone` to `attention`,
  `running`, `waiting`, `ok` or `muted`; never rely on color alone.
- `SegmentedControl` takes short, unique `options`, a selected `value` and
  `onChange`. Keep its equal-width tabs on one line.
- `Sheet` takes `title`, `open`, `onOpenChange` and `items` (row props plus
  stable `id`). Set `searchable` to filter titles. Selecting a row invokes
  its `onPress` and requests dismissal with `onOpenChange(false)`. Let the
  SDK modal own dismissal and its `FlatList` own scrolling.
- Use `Disclosure` for Show/Hide controls and `LabeledInput` to keep input
  labels visible and accessible after typing.
