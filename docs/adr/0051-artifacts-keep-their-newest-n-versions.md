# ADR 0051: Artifacts keep their newest N versions

- Status: accepted
- Date: 2026-12-12
- Departs from: ADR 0004 (every artifact version is kept as a numbered snapshot, none ever deleted);
  amends ADR 0022 (only boards keep their newest 200 versions). Builds on ADR 0014 (full-folder
  snapshots in `.versions/<n>/`).

## Context
Every save of a design, doc or whiteboard writes a full snapshot of the folder to `.versions/<n>/`
(ADR 0004, ADR 0014), and none was ever deleted. A busy design (an agent iterating, a person nudging a
layout) grows without end: in app data for a Personal artifact, and in the repository for a shared
one, where every snapshot is a committed copy. Boards already pruned to their newest 200 versions
(ADR 0022, `pruneVersions`), because a drag is a version. A setting for the keep count is planned
(Settings › Artifacts), so the store needs a count it can read at any time.

## Decision
- `ArtifactStore` takes `keepVersions?: () => number | 'all'` (replacing the board-only
  `boardKeepVersions`). It is a getter, read at every commit, so a changed setting applies at each
  artifact's next save without restarting the store. Default `DEFAULT_KEEP_VERSIONS` = 50.
- After every commit of any kind, the snapshots older than the newest `keep` are removed
  (`pruneVersions`): folders first, then their `versions.json` entries; a failure is swallowed and
  retried at the next commit. Pruning runs only after a commit: lowering the setting deletes nothing
  until that artifact's next save, and raising it brings nothing back.
- `'all'` keeps every version of a design, doc or whiteboard. Boards keep `min(keep, 200)`
  (`BOARD_KEEP_VERSIONS` stays a hard cap, `'all'` included); `versionsKept(kind, keep)` computes it.
  A value that is not a whole number of at least 1 (or a getter that throws) counts as the default.
- A pruned version (at most the current one, with no `versions.json` entry and no snapshot folder)
  gets one message for every kind from `restore`, `readVersion`, `files(id, v)` and
  `readFile(id, p, v)`: `v12 of <title> is no longer kept: oIDE keeps the newest 50 versions of each
  artifact.`, an `ArtifactError` `invalid_input` / `no_content`. A version past the current one keeps
  its existing error.
- Only the snapshot folder is removed: a board's card image hard-linked into kept snapshots (and the
  root) stays readable through them.

## Consequences
- App data and repositories stop growing without end; History shows at most the newest N versions.
- For repo artifacts, pruned snapshots show up in git status as deleted files under
  `.oide/artifacts/<slug>/.versions/`, to be committed like any other change of the artifact.
- Versions older than the keep are gone for good; a person who wants every version sets `'all'`
  (boards still stop at 200). History and compare must say when older versions are no longer kept.
- An agent's `seenVersion` check already treats a version with no record as someone else's, so a
  pruned version never lets a stale write through.
