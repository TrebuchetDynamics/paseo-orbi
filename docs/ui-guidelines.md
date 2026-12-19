# Orbi screen guidelines

## 4. Plain language

Use `shared/copy.ts` for label roles, stages, failures, actions, explanations,
decision classes and freshness. Say what happened and what the operator can do.
For example: “The model provider account is out of funds. Top up the model
provider account.” Keep raw codes inside a Diagnostics `Disclosure`. Put general
disclaimers in the operator guide. Keep a warning on screen only when it changes
what the operator can do, such as “Actions are hidden until services are read again.”

## 5. One status in one place

Use `Section` from `client/ui.tsx`. Show **Current, Partial, Stale, Unavailable,
Off, Offline** or **Loading** once beside the title, with the relative update
time when known and optional Refresh in the same header row. Use the observation
claim, not a second interpretation of the payload. Always pair color with text.

## 6. One control style

Use `ActionButton` or a `Row` built on it for every pressable, with a minimum
44 × 44 target. Use `Disclosure` for Show/Hide controls. Use `LabeledInput` so
every input has a visible label and the same accessible name, even after typing.
Use only `theme.colors` for colors.
