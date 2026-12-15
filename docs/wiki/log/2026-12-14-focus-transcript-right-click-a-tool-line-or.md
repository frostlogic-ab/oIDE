## [2026-12-14] build | Focus transcript: right-click a tool line or a message

Transcript rows get a right-click menu through `useContextMenu`. A tool line offers Copy command, Copy path,
Open in Files (the file from the agent's worktree), Copy output and Expand / Collapse. The command and path
come from `toolCallTarget`, which reads them through `permissionCopy`. That function now also knows Read /
`read_file`, so there is still one parser. A message offers Copy text and Copy as Markdown (`rowToMarkdown`,
now exported from the transcript export). The user's own message also offers Put in composer, which fills
the draft and never sends. A right-click over selected text or a link leaves the native edit menu to open.
New `context_menu_opened` surfaces: `focus_tool_line`, `focus_message`.

Pages: [screen-focus](../pages/screen-focus.md#right-click-a-row),
[design-system](../pages/design-system.md#right-click-menus) (the selected-text exception),
[telemetry](../pages/telemetry.md).
