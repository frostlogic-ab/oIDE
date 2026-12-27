## [2026-12-27] build | The merge queue says why Verified work is not merging

Two Verified agents sat for half an hour: the server's git had no name and email, the merge commit failed, and oIDE
treated it as a passing error while the queue looked empty ([verification](../pages/verification.md#landing-no-identity)).

- New hold `no_identity`: git is asked before landing and before a batch, and the same error in the middle of a step
  starts it too. It is no failed try; the work stays queued and lands once the identity is set. The status bar, the
  board and Review show the two commands in full.
- Work that waits for its next try (`retrying`) and work the queue stopped landing (`stopped`) is in `landing.status` with
  the last error, and in the same three places ([verification](../pages/verification.md#landing-retries)).
- New project creation and landing share one matcher for git's error (`isMissingIdentity`, `packages/git`).
