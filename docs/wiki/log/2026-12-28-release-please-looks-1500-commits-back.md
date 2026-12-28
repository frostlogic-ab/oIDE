## [2026-12-28] build | Release Please looks 1500 commits back

release-please reads at most 500 commits back by default. With 586 commits on `main` since v1.14.0 it no longer reached
the last release ("Expected 1 commits, only found 0"), and the 1.15.0 release PR lost its 16 oldest `feat` and `fix`
lines. `release-please-config.json` now sets `commit-search-depth` to 1500, and the job may take 20 minutes instead of 10
(500 commits took 2 min 42 s). Each commit still costs one API request; the workflow runs hourly, not on every push. See
[release-pipeline](../pages/release-pipeline.md).
