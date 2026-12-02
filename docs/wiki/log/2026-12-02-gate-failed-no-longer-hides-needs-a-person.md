## [2026-12-02] build | Gate failed no longer hides Needs a person

"Rerun only the failing test files" changed `.oide/checks.json` (a path that always needs a person),
ended "Gate failed: the checks were cancelled before they finished", and was merged by hand 30 s later:
nothing on the card, the Wall or Review's merge confirmation said it touched a guarded path. Now every
gate end (Gate failed, Checks did not run, not only a pass) waits for the paths check, and both states
show together: the card comment "Gate failed · needs a person: .oide/checks.json. <reason>", the Wall's
two badges side by side (the Needs a person tip names the paths), Review's "Gate failed · needs a
person" headline above the list of paths, and the paths in the merge confirmation. ADR 0035 gains an
amendment; `needsPersonPathsText` (`@oide/protocol`) is the one phrase for the paths. No telemetry change.

Pages: [human-paths](../pages/human-paths.md), [verification](../pages/verification.md),
[screen-wall](../pages/screen-wall.md), [screen-review](../pages/screen-review.md).
