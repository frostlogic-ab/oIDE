## [2026-12-02] build | Wall tile: PR row wraps inside the tile

A queued or running tile whose agent has a PR put "View PR #n", the state badge, Auto-merge and CI in one
non-wrapping `PrLink` inside the footer's trailing group, so on a normal-width tile the row ran past the
card's right edge (the Open button sat outside it). The footer now renders `PrButton` and `PrStatus` as
separate items, so the trailing group wraps inside the tile. Updated [screen-wall](../pages/screen-wall.md).
