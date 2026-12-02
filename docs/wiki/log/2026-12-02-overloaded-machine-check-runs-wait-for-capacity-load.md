## [2026-12-02] build | Overloaded machine: check runs wait for capacity, load failures retry without a round

As more agents submitted, the gate's own check runs overloaded the machine and failures grew from round
to round; a cancelled run counted as a failed round, and the one flaky rerun ran again right away under
the same load. The gate now treats load as the machine's problem, not the builder's
([verification](../pages/verification.md#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm)):

- `ChecksService` starts a gate run only while the CPU is under 85 % (sampled from `os.cpus()`, since
  `loadavg` is 0 on Windows), two gate runs at least 5 s apart, and one run at a time while two or more
  agents work. A held run shows "Checks waiting for the machine" (`ChecksRun.waiting`), at most 15 min.
- A finished run is `environment` when no failed check shows a code failure and a check timed out, took
  more than 2× its typical duration (median of its last passes, per project), or failed only with load
  symptoms (test timeouts, EPERM/EBUSY, workers that could not start).
- The gate retries an `environment` or cancelled run after 2, 5 then 15 min, never as a round and never
  sent to the builder; after 3 retries it hands the work over.
- Two or more agents failing the same test files within an hour raise one "The line has a problem: same
  failures in N agents" (one Wall banner, one notice, counted once under Needs you).
- Telemetry: `checks_run` gains `outcome: environment` and `waited_ms`
  ([telemetry](../pages/telemetry.md)). Testing notes: [testing](../pages/testing.md#load-and-flakes).

Review round 1: a person's Cancel in Review is handed over and a run refused at start (checks not
accepted, worktree gone) ends `checks-missing`, neither retried as the machine (`ChecksService.endReason`). An agent's
line-alarm record is cleared when it submits again or passes, and "the same files" now means the shared
files are at least half of each run's. `slow` needs 30 s over the typical time too, and the CPU sampler
starts a fresh window after 15 s instead of averaging a quiet spell.
