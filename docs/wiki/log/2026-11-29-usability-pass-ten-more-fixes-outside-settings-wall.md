## [2026-11-29] review | Usability pass: ten more fixes outside Settings, Wall and Review

An audit of the header, command bar, Spawn, Files, Artifacts, Marketplace, Source control and web
mode for small user-facing defects (Settings, Wall, Review, Focus, Accounts and Boards were left to a
parallel pass). Ten were fixed:

1. Update: Restart now locks and reads "Restarting…", so a second click cannot install twice; the
   release-page button no longer swallows its error.
2. Links that main refuses (off the allow-list) toast the reason instead of doing nothing: whiteboard
   links, Markdown links in Files and in the artifact preview, the deploy toast's Open, the Source
   control PR label and the header logo. (Focus, Review, Settings and Wall call sites were left to
   the parallel pass.)
3. Artifacts: Rename and Delete wait for the change (Esc, scrim, Cancel), read "Renaming…" /
   "Deleting…", and show a failure instead of losing it in a closed dialog.
4. Marketplace: the install / update consent dialog reads "Installing…", and its Cancel becomes Hide
   (the install carries on and toasts its result); cut-off tool descriptions and a found MCP
   server's command have tooltips.
5. Artifacts: Ctrl/Cmd+Enter saves an edited feedback comment; "1 comment not sent".
6. Command bar: full names and paths as tooltips on cut-off rows; Jump to session with no agents says
   so instead of "No matches".
7. Spawn: Add context moves focus into its panel and back to the trigger after Add; its error clears
   as the user types.
8. Files › Search: the greyed-out Replace buttons say why; a match's tooltip has its line; "1 match".
9. Files: the greyed-out Terminal and New terminal say why; cut-off project and branch names in the
   tree header have tooltips.
10. Web mode: the folder picker stops saying "Loading…" after a failed load, and its greyed-out
    Choose says why.

Rules recorded in [design-system](../pages/design-system.md) (Accessibility). No telemetry change:
these fix existing flows and answer no new product question.
