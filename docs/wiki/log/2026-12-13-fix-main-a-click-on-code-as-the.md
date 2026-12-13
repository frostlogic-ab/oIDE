## [2026-12-13] build | Fix main: a click on Code as the last variation goes is not undone

CI on `main` at 84c3bfe failed on Windows: `Editors.test.tsx` › Variations › "Use this one … then Discard the
others" could not find "Source of Relay landing" right after clicking Code. Cause, in the product: the Viewer's
effect that leaves an emptied Variations view called `setModeState('preview')` from a closure that still saw
`variants`. On a slow runner React had not run it when the click landed (RTL's `waitFor` saw the commit before the
effect's Scheduler task), so it ran after the click's update and put the view back on Preview. It now uses an
updater that only turns `variants` into `preview`. A new test clicks Code inside the commit's MutationObserver
callback, which fails every time without the fix. See [screen-artifacts](../pages/screen-artifacts.md#variations).
