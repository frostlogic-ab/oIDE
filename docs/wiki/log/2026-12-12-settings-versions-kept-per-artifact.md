## [2026-12-12] build | Settings: Versions kept per artifact

The artifact store's keep-the-newest-N mechanism (ADR 0051) gets its setting: `settings.artifacts.keepVersions`
(a whole number from 5 to 1000 or `'all'`, default 50; older settings files parse to 50), passed to
`new ArtifactStore({ keepVersions: () => settings.get().artifacts.keepVersions })` in main, so a change
applies at each artifact's next save. Settings › Artifacts & claude.ai gets a History section with
Versions kept per artifact (a number field and a Keep all switch, `KeepVersionsSetting`); a lower number,
or turning Keep all off, asks first in a confirm dialog, and Cancel leaves the setting as it was. Search
finds the section with `versions`, `history` or `keep`. Telemetry: `setting_changed` gains the key
`artifacts.keepVersions` (never the number). Pages: [artifacts](../pages/artifacts.md),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md); site guide
`docs/site/guide/screens/settings.md` and `artifacts.md`.
