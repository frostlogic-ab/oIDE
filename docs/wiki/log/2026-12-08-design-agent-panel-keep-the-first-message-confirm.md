## [2026-12-08] build | Design agent panel: keep the first message, confirm deleting a conversation, open the rules from their chip

From the design usability review. Three fixes to the artifact Agent panel
([screen-artifacts](../pages/screen-artifacts.md), [artifacts](../pages/artifacts.md)):

- **The first message is kept.** Before a conversation exists, the start composer's text, attachments and
  sketch scenes are kept per artifact in memory (`composerDrafts.ts` › `FirstMessageDraft`), so switching
  artifact or screen no longer loses a long brief and its sketches. Starting the agent keeps only what was not
  sent. `useAttachments` takes `initial` items to restore them.
- **Deleting a conversation asks first.** History's trash icon already went through main's native confirm;
  for an artifact conversation main now asks "Delete this conversation permanently?" (no worktree or commits
  text), the button says "permanently…", and a toast confirms the delete with focus kept in the list.
- **The rules chip opens the rules.** "Follows …" is a button that opens the doc (Artifacts) or the project
  file (Files). "Can't read …" shows its reason as visible text under the row with Choose other rules…,
  instead of a tooltip only.
