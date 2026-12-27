## [2026-12-27] build | Show what changed since you approved a card

A card that changed after its approval told the person to read what changed, but showed nothing. The card panel now
shows it right above Approve: title, description (line diff), blockers and linked designs.

- The approval record gains `approvedVersion` and `approvedHash` (optional, set by main only): a board version that
  shows the card as the person approved it, and the hash of the card in it. `artifacts.boardApprovals` returns both.
- The version follows the board while the card is unchanged, so removing old versions (ADR 0051) does not lose the text.
- The version is shown only when its card matches the hash (a pull can replace a repo board's snapshots). Otherwise,
  and for records from older builds, the panel says that the earlier text is not available.

Pages: [kanban-boards](../pages/kanban-boards.md), [storage](../pages/storage.md), [security](../pages/security.md).
