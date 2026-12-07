## [2026-12-07] build | Search matches every word in Settings, board cards and the Marketplace

Search settings, the board's Search cards and the Marketplace search treated the query as one phrase, so
"reviewer rounds", "auto merge" or "gate flaky" found nothing. The Wall's word split now lives in one shared
helper, `lib/search.ts` (`queryWords`, `matchesWords`: every word, any order, case-insensitive, `-` and `_`
read as spaces), used by the Wall, Settings, `filterCards` and the Marketplace `matchesQuery`. A section chosen
from Search settings (Enter or a click) also lands on the first row whose title or description holds the
words: it opens a collapsed Settings › Projects panel if needed, scrolls, focuses and briefly outlines the row
in the accent (no fade under reduced motion). No matching row leaves the section at the top.
Pages: [screen-settings](../pages/screen-settings.md#layout), [kanban-boards](../pages/kanban-boards.md#ui),
[screen-artifacts](../pages/screen-artifacts.md), [screen-marketplace](../pages/screen-marketplace.md),
[screen-wall](../pages/screen-wall.md).
