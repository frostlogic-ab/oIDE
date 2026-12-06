## [2026-12-06] build | Autopilot's main-fails hold ends once main is fixed

"Autopilot holding: main fails Build" stayed after main was fixed, until oIDE restarted (the record is in
memory). Three ways it could get stuck, all fixed:

- `runShellCommand` waited for `close`, which never comes while something the command left running (a
  build server, a daemon) holds its output pipes; a kill after the shell had ended returned without the
  pipe fallback. Base runs go one at a time, so one such run blocked every later look at main. It now gives
  up on the pipes 5 seconds after the shell ends.
- A look at a new tip that gave no answer (the setup failed in the base worktree, a busy machine) kept the
  old record under the new commit. A record now names only what failed on its commit: unanswered checks on
  a new tip are dropped, and every check of the record is asked again there.
- A check list that was no longer accepted left the record as it was; it now clears it. An unanswered look
  on the same tip keeps the record for another 30 minutes instead of running on every Autopilot tick.

Pages: [verification](../pages/verification.md) (What main fails).
