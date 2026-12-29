## [2026-12-29] build | What first-run setup remembers

The setup wizard (design "First-run setup wizard") needed a memory before its screens. Main now keeps the answers, the steps
gone through, and whether setup opened and was left, the same for every window: `SetupService`, `setup.get` / `setup.update` /
`setup.claimOpen`, the event `setup.changed` and the store `useSetup`. A profile is told to be new once, before What's new
records its version, with the check What's new uses. ADR 0070 records the eight decisions of the design.

No screens yet, and nothing sends the five new telemetry events. A new profile that is in use before a window ever asked for
setup is not surprised by it later.

Page: [setup](../pages/setup.md).
