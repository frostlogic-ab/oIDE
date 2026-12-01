## [2026-12-01] build | What's new dialog after an update

After an update, the first window shows a dismissable "What's new in oIDE x.y.z" dialog with the
changelog of every version since the one the user last ran, from the CHANGELOG.md bundled into the
build (`__OIDE_CHANGELOG__`). Main decides (`WhatsNewService`, last version in `ui_state`); fresh
installs see nothing; closing records the version. New IPC `app.whatsNew` / `app.whatsNewSeen`, new
telemetry event `whats_new_closed`. Pages: [whats-new](../pages/whats-new.md) (new),
[telemetry](../pages/telemetry.md), [release-pipeline](../pages/release-pipeline.md),
[packaging](../pages/packaging.md).
