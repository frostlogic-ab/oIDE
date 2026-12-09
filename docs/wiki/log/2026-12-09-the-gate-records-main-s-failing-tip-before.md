## [2026-12-09] build | The gate records main's failing tip before it says base-failing

`BaseChecksService.compare` used to record what main fails on a background chain, after the gate had already
published `base-failing`. Autopilot turned on in that gap saw no hold and started a card; the status-bar E2E
("a full bar…") did exactly that on slow Windows git calls and failed on its first attempt. Now a failure on
a base that *is* the default branch's tip (its answer is already known, no run) is recorded before `compare`
returns; an older base still asks the tip in the background. See
[verification › What main fails](../pages/verification.md).
