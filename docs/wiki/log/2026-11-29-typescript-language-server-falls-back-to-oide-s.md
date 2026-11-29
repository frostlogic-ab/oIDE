## [2026-11-29] build | TypeScript language server falls back to oIDE's TypeScript 5.9 on TypeScript 7 workspaces

The Files editor showed "TypeScript language server failed" in this repo: the user's global
`typescript-language-server` (on PATH, so it wins over the bundled one) found the workspace's
TypeScript 7.0.2 and its own global TypeScript 7.0.2, neither of which has `tsserver.js`, and exited.
Main now passes `tsserver.fallbackPath` to oIDE's TypeScript 5.9 for the built-in TypeScript server,
whichever copy runs. Pages: [Files screen](../pages/screen-files.md#language-servers).
