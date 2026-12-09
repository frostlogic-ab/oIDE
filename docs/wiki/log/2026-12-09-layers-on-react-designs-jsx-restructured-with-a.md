## [2026-12-09] build | Layers on React designs: JSX restructured with a static parent

The Layers panel's duplicate, delete, move, group, ungroup and rename now write React designs
(card c_1g3c2vx66a, found on the Layers panel card). Main (`design-edits-jsx.ts` `applyJsxFile`)
restructures an element written as a direct child of a host element or fragment of its file, read
with Sucrase's tokenizer (`readJsx(…).nodeAt`: the whole range and the static parent); an element in
`{…}`, a component's root or a component's child is refused `expression`, which Save turns into a
request for the agent. The renderer sends an edit only when each element it names is the only one in
the page made from its source (`isRestructurable`, counted in the Layers tree). HTML and JSX edits now
share `design-edits-text.ts` (`TextDoc`: cuts, references followed through them, indentation).
Pages: [artifacts.md](../pages/artifacts.md#direct-edits),
[screen-artifacts.md](../pages/screen-artifacts.md#layers-panel).
