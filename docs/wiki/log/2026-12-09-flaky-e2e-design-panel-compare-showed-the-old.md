## [2026-12-09] review | Flaky E2E: Design panel Compare showed the old h1: already fixed by 2a6c11e2f

Card c_00nxcdzddy reported that `e2e/artifacts.spec.ts` "Design panel: a heading's size and colour…" failed
with retries off: Compare's modified side read `<h1 style="margin: 0">` (v1) instead of the edited tag, right
after the Styles test failed in the same session. It looked like state left by the earlier test.

It was not a flake and not leaked state. Both failures were deterministic and both were fixed on `main` in
2a6c11e2f, a few minutes after the card was filed:

- Compare's code diff opens **Inline** when the Agent panel is open. Monaco then puts the deleted line in a
  `.view-lines.line-delete` view zone inside the *modified* editor, so `.editor.modified .view-lines` with
  `.first()` read the deleted v1 line. The test now reads `.view-lines:not(.line-delete)`, as
  `files-diff.spec.ts` does. The card's "received" text is exactly that deleted line.
- Styles: the variable Save moved to the Design panel's "Save variable changes" strip; the test now clicks it.

Checked on current `main`: `playwright test e2e/artifacts.spec.ts --retries=0 --workers=1` passed 19/19 twice
in a row on Windows. No code change was needed. Lesson: before you call an E2E failure flaky, check whether
`main` has moved since the failing run. A failure that repeats on every run is deterministic, not flaky.
