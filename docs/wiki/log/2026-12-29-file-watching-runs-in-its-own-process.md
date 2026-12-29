## [2026-12-29] decision | File watching runs in its own process

A signal can end the native thread of `@parcel/watcher` on Linux, and closing what is left can block the calling thread forever: main
stood still for 11 hours. New `main/watcher/`: the library in a child process that main pings, kills with SIGKILL when it freezes, and
replaces on the next subscribe ([ADR 0071](../../adr/0071-file-watching-runs-in-its-own-process.md)). Built and tested only:
`GitService` still calls the library itself until the next change. Checked once by hand in a real Electron 45.4.1 utility process.
See [reliability › The file watcher process](../pages/reliability.md#the-file-watcher-process).
