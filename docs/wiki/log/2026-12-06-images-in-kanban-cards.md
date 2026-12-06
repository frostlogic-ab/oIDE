## [2026-12-06] build | Images in kanban cards

A card's description can now show screenshots, so a person can show an agent what they mean. Paste or
drop an image while editing the description (or **Add image**): it becomes `images/<sha256>.<ext>` in the
board's folder, shown by `![Screenshot](images/<hash>.png)`, and is saved with the text in one version
(`artifacts.boardApply { images }`; main checks type, size and hash, and drops files no card shows).
Unchanged images are hard-linked into each snapshot, so 200 kept versions share one file. `board_read`
with a card id sends the card's images to the agent as MCP image content, never one that does not hash
to its name, and the card's goal says to look at them. Because the body names each image by its hash,
an approval of the text covers the pictures too. New telemetry event `board_card_images_added`.
Pages: [kanban-boards](../pages/kanban-boards.md), [screen-artifacts](../pages/screen-artifacts.md),
[mcp-server](../pages/mcp-server.md), [telemetry](../pages/telemetry.md).
