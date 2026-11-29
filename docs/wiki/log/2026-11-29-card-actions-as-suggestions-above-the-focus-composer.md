## [2026-11-29] build | Card actions as suggestions above the Focus composer

The Wall tile offered Review diff, Open PR and Push once an agent's work waited for review, but the
agent's transcript (Focus) offered none of them. They now show as a row of suggested actions above
the composer (Open artifact and Commit for an artifact agent). The buttons moved to the shared
`screens/Wall/components/ReviewActions.tsx`, so the tile and Focus show them under the same
conditions. Pages: [screen-focus](../pages/screen-focus.md), [screen-wall](../pages/screen-wall.md).
No telemetry change: `pr_opened` and `pr_pushed` are observed in main whichever screen started them.
