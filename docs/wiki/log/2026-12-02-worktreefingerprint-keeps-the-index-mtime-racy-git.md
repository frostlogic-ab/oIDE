## [2026-12-02] build | worktreeFingerprint keeps the index mtime (racy git)

`worktreeFingerprint` copied `.git/index` to a temp file for `git add -A`. On Linux and macOS the copy
got a fresh mtime, so git's racy-git check (entry not older than the index means re-hash) no longer
fired: a same-size edit made in the same second as the index write matched the cached stat and was
missed. The gate could then treat changed work as unchanged. It showed as a flaky
`fingerprint.test.ts` on ubuntu CI (it never failed on Windows, where CopyFile keeps the mtime).

The copy now gets the real index's mtime, read before copying and rounded down to the second, so it
can only flag more entries as racy, never fewer. A new test pins the file and the index to the same
second (with `core.trustctime` off, since ctime cannot be set) and fails deterministically without
the fix. See [git-worktrees](../pages/git-worktrees.md#worktree-fingerprint).
