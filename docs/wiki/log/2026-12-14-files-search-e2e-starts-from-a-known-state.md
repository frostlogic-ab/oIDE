## [2026-12-14] build | files-search e2e starts from a known state; command bar groups have roles

`files-search.spec.ts` no longer clicks the body at (700, 400) before Ctrl+K. That point is in the middle of the
Wall's empty state ("Start a project" or "No agents yet" buttons). Instead the spec waits for "No agents yet",
then `knownState(page)` checks that no dialog is open, dismisses toasts and blurs to the body. Command bar result
sections are now `role="group"` named by their heading, so the spec finds the result inside the Files group by
role. Page-wide tab and Monaco locators are scoped to the "Open files" tab strip and the editor host. Updated
[testing](../pages/testing.md) (known state, group locators, run one spec by its path).
