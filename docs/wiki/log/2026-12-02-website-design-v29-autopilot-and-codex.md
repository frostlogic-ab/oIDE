## [2026-12-02] ingest | Website design v29: Autopilot and Codex

The "oIDE Website" design artifact moved from version 28 to 29 ("Codex support and the Autopilot
software factory"). `Full.dc.html`, `site.css` and `canvas.json` are copied to
`raw/design/website-2026-12-02/`. What reached the home page (`Landing.vue`, `site.css`):

- **Autopilot section** (`#autopilot`, "Autopilot · new in 1.0", between Review and Extend): the
  six-station line (`line`), the board on Autopilot drawn in CSS (`kanban`), the verification gate
  (`gate`), the Governor and its readiness panel (`readiness`) and three facts. A fourth Cowork door,
  a nav link and a footer link point to it; the Boards article links to it too. See
  [autopilot](../pages/autopilot.md) and [verification](../pages/verification.md).
- **Codex next to Claude Code and Antigravity**: hero, fourth claim, Spawn (Codex approval policy
  and sandbox, plus schedules), Models (presets are Claude Code only), How it works, "You also need"
  (Codex 0.172 or later), two new compare rows, FAQ (two new Autopilot entries) and the legal line.
- **1.0**: the hero and Download labels say 1.0 instead of preview; "Boards · new" is now "Boards".
- **Section backgrounds**: Extend is plain and Teams is `alt`, so no two plain sections touch.

Site-only change: the header now holds seven links, so link text no longer wraps, links have 9px
side padding, and under 1180px GitHub and Discord show as icons (with `aria-label`s) and the
Download button drops the system name; the nav links hide under 1000px. Also fixed a bare
`localhost` URL in `guide/worktrees-and-review.md` that VitePress counted as a dead link and that
failed `pnpm docs:build`.

Copy corrected against the wiki where the design overstates: only an agent's or a pull's edit
voids a card's approval ([kanban-boards](../pages/kanban-boards.md)); the reviewer agent (station
04) is off by default like 05 and 06; the 80% usage ceiling reads Claude plans only
([codex](../pages/codex.md)); Pause holds every board rather than stopping it. The design artifact
still has the original wording.

See [docs-site](../pages/docs-site.md).
