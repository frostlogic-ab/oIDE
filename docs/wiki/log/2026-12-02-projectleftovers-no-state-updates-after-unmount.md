## [2026-12-02] build | ProjectLeftovers: no state updates after unmount

A CI run passed all tests yet failed on one unhandled `ReferenceError: window is not defined` from
`ProjectLeftovers.tsx`: the leftovers load (and its one-folder-at-a-time size loop) kept going after the
test unmounted the block, and its `finally { setLoading(false) }` reached React's `setState` after jsdom
was torn down. Unmount now bumps the load generation (the loop and every later `setState` stop) and a
delete that finishes after unmount no longer sets state or reloads. A new test holds a size read,
unmounts, releases it and checks that no further size is read. Updated
[screen-settings](../pages/screen-settings.md).
