## [2026-12-28] build | Release Please runs hourly, not on every push

Release Please failed on `main` from 00:27 UTC with "API rate limit exceeded for installation", and CodeQL with it. No
merge broke it: release-please fetches the files of each commit since the last release with one REST request (389 in the
last green run, up to 500), on every push, and `main` had up to 28 merges an hour. release-please has no setting to turn
that off, and a lower `commit-search-depth` would drop changelog lines. `release-please.yml` now runs hourly, by hand,
and at once when the release PR merges (a push that changes `.release-please-manifest.json`). Cost: the release PR can be
an hour behind, so run the workflow by hand before merging it. See [release-pipeline](../pages/release-pipeline.md).
