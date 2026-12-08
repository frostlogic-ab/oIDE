## [2026-12-08] build | Design panel direct edits for React designs, in Tailwind

The Design panel now edits React designs (`.jsx` / `.tsx`) directly, in the design's own language
([screen-artifacts.md › Direct edits](../pages/screen-artifacts.md#direct-edits-design-panel)): with a
`className` string, a change becomes the Tailwind class of its group (`text-xl` → `text-3xl`,
`bg-slate-800` → `bg-indigo-600`; `md:` / `hover:` classes left alone; off-scale values as arbitrary
ones), else it is merged into the `style={{ … }}` object; plain JSX text is replaced and text written as
code is a request for the agent ([artifacts.md › Direct edits](../pages/artifacts.md#direct-edits),
`services/design-edits-jsx.ts`, `@oide/protocol` `tailwind.ts`). A React selection shows its classes as
chips (remove, add with completion) read through the new `artifacts.designSource`, and "Edits all N"
for an element made in a loop. The panel reads Tailwind v4's `oklch()` colours. ADR 0046 gained an
amendment (React designs); `design_edit` has a new section, `classes`
([telemetry.md](../pages/telemetry.md)).
