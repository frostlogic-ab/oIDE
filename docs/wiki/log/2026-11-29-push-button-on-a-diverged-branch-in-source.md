## [2026-11-29] build | Push button on a diverged branch in Source control

When a project's main checkout was both behind and ahead of its upstream ("3 behind origin · 1 to push"),
the Source control card offered only **Pull…**, so there was no visible way to push. The card now also
shows **Push…** in that state. A plain `git push` would be rejected as non-fast-forward, so it opens the
same rebase-or-merge dialog with **Push to <upstream> when done** ticked. See
[screen-source-control](../pages/screen-source-control.md).
