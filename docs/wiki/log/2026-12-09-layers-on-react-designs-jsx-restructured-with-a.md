## [2026-12-09] build | Layers on React designs: JSX restructured with a static parent

The Layers panel's duplicate, delete, move, group, ungroup and rename now write React designs
(card c_1g3c2vx66a, found on the Layers panel card). Main (`design-edits-jsx.ts` `applyJsxFile`)
restructures an element written as a direct child of a host element or fragment of its file, read
with Sucrase's tokenizer (`readJsx(…).nodeAt`: the whole range and the static parent); an element in
`{…}`, a component's root or a component's child is refused `expression`, which Save turns into a
request for the agent. The renderer sends an edit only when each element it names is the only one in
the page made from its source (`isRestructurable`, counted in the Layers tree). HTML and JSX edits now
share `design-edits-text.ts` (`TextDoc`: cuts, references followed through them, indentation).
Review round 1: a React group's reference is `<file>:<newId>` in the renderer too (`fileOfSrc` read
`App.jsx:12` from `App.jsx:12:5`); React structural edits are no longer applied live to the DOM React
owns (only a rename is); and edits naming the new elements of an edit refused as code join the request
instead of being dropped.
Review round 2: a JSX move stays inside the element's own static tree (into another component or
out of a `.map` callback its names would not resolve), and Layers takes no further structural change
of a React design while one is pending unshown (the tree is stale until Save).
Pages: [artifacts.md](../pages/artifacts.md#direct-edits),
[screen-artifacts.md](../pages/screen-artifacts.md#layers-panel).
