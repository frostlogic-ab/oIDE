# ADR 0067: The line is a view of the Agents screen

- Status: accepted; the default view since 2026-12-27 (see [Amendment](#amendment-2026-12-27-the-line-is-the-default))
- Date: 2026-12-27
- Departs from: the build brief and the Mission Control canvas, whose Agents screen is a wall of tiles

## Context
A tile takes about 300 × 300px, so six to nine agents fill the screen. People run thirty. Then the tiles scroll, and
nobody sees where work piles up: how much waits for a slot, for the person, for checks or for a merge. The oIDE Design
shows the agents as one line instead: five steps from left to right, one short row per agent.

## Decision
The Agents screen gets a third view, **Line**, beside **Tiles** and **Archived**. It is a view, not a new screen: the
same agents, project scope, search, keys and notices. Tiles was the default until the line was complete (see the
amendment). Tiles and Archived stay.

What differs from the Mission Control wall:

- **Columns, not a grid.** Queued, Working, Checking, Ready to merge, Landed today, as wide as 1, 3, 1, 1, 1.
  `lib/line.ts` decides the step, the mark and the order. Each column scrolls inside itself; the page does not.
- **A row, not a card.** 26px: a status mark and the title. The rest (status, since when, what the agent does or asks) is
  in the tooltip, on hover and on keyboard focus. Replying, reviewing and the context ring are one click away, in Focus.
- **No sidebar, no Artifacts aside, no filter chips.** A project picker in the bar sets the same shared scope. The
  columns sort by step, so the chip picked in Tiles does not apply.
- **Y and D still answer** the focused row's own request, which its tooltip shows. They follow `allowedFromTile`: what
  must be read in full (starting an agent, a plan, a question) is allowed only in Focus. A focused row that a search or
  another project hides is never answered.
- **One answer for several agents.** The cards along the lower edge group agents that wait for the same answer. A permission
  answer is a security decision: a group holds only requests of one project with the same tool and exactly the same input,
  each is answered on its own as allow once, and what `allowedFromTile` refuses is only opened in Focus.
- **No Undo on Allow and Resume.** The design shows Undo on every answer. An answer already given to a CLI cannot be taken
  back, so the toast only says what was done and which agents did not get it.
- **Nothing about blocked work.** The design's "2 more wait behind them" is left out: only board cards record what they block.
- **Reviewers have no row.** The builder they review stands for them, in Checking.

## Consequences
- Thirty agents fit on a 1100 × 700 window, and the counts show where they wait.
- A row says less than a tile. A new kind of notice on a tile needs a place in the line too: a mark, the status text or a
  banner above the columns.
- Times show only where the summary records when the status began. "Running" has none, so its tooltip has no time.
- Rows do not announce status changes to screen readers as tiles do; the name of each row has its status.
- The design's help lines with usual times ("Usually 48m each"), the river, the answer cards and the landed rows come
  with their own cards. Until then the help lines say what the step is, and Landed today is only its heading.
- `wall_view_changed` tells whether people pick the line and stay on it.

## Amendment 2026-12-27: the line is the default
The river, the answer cards, merging and what landed are there, so Agents opens on the line.

- The live view picked last (Line or Tiles) is kept on this computer in `settings.ui.agentsView`, `line` when nothing was
  picked, also for people who had only the tiles before. Archived is never kept: it is a place to look something up.
- The kept view decides only what a window opens on. A pick in one window does not move another.
- A new request or question shows its toast on the line, as on other screens: a row has only a mark, and an answer card
  says how many ask, not who. On Tiles the tile shows the request itself, so there is still no toast.
