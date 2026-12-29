## [2026-12-29] build | The image and the packaged app prove their file watcher

A build whose `@parcel/watcher` does not load starts normally and silently stops noticing changed files. Two checks now stop it:
`tools/watcher-check/run.mjs` at the end of the Docker build stage, and `tools/watcher-check/packaged.mjs` in `release.yml`, on an
unpacked build before the step that uploads ([why not an `afterPack` hook](../pages/packaging.md#the-packaged-watcher-check)). `main.log`
has a new line for it, `file watcher process is watching`.

The packaged check failed at once on the arm64 app: pnpm installs the prebuilt packages of its own CPU only, so the arm64
app for Linux shipped with x64 binaries: no terminal, file watcher or voice (seen in a local build; Windows arm64 and macOS x64 are
packaged the same way, not opened here). Fixed with
`pnpm.supportedArchitectures` and `files` patterns per CPU ([packaging › What ships](../pages/packaging.md#what-ships)).
