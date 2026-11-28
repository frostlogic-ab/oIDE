## [2026-11-28] decision | oIDE as default editor on install, loose files in Files

The Windows installer gets a "Default editor" page: oIDE is always under Open with for
.js/.ts/.html/.css/.md (and .mjs, .cjs, .jsx, .mts, .cts, .tsx, .htm, .markdown), and becomes their
default app only when the box is ticked (off by default, kept across silent updates, undone on
uninstall). macOS and Linux register oIDE as an alternate editor. Files handed over by the OS (a
double-click, the command line, the macOS Dock) or picked with the new Files › Open file… open in
their project when they are in one, else alone as a loose tab backed by a single-file root that
allows exactly that file. ADR 0023. Pages: [file-associations](../pages/file-associations.md),
[screen-files](../pages/screen-files.md), [security](../pages/security.md),
[packaging](../pages/packaging.md), [telemetry](../pages/telemetry.md).
