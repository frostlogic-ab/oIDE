## [2026-12-01] build | Badge and chip tooltips: keyboard-reachable, one source of wording

The Autopilot line's badges and chips now explain themselves with the kit's `Tooltip` instead of a
native `title`: on the Wall tile the verification gate badge, the reviewer badge, the verdict, "Needs
a person" and "Started by Autopilot"; on the board the Next, Blocked, Not approved and Changed since
approved chips; and the board header's Autopilot state line. Each is a tab stop, so the tooltip opens
on keyboard focus as well as hover, and it is the element's accessible description.

The wording moved into one module, `apps/desktop/src/renderer/src/lib/badgeTips.ts`: the gate states,
approval states and Autopilot hold reasons as exhaustive records, plus helpers that put the specifics
first (round and reason, file count, verdict summary, blockers by title and column). The matching
one-time tips and the card panel's approval line use the same sentences. Main now sends `usage` with a
`usage_ceiling` hold so the tooltip can say "Plan usage 84%, ceiling 80%". Pages updated:
[screen-wall](../pages/screen-wall.md), [kanban-boards](../pages/kanban-boards.md),
[autopilot](../pages/autopilot.md). No telemetry change.

After review: the Verified, gate-failed, reviewer and review-limit sentences were made true to the
gate and the governor (reviewer off, checks skipped, permission prompts count as waiting); main's new
Autopilot one-time tips (`board.autopilot-next`, `board.autopilot-holding`,
`wall.started-by-autopilot`) now take their words from `lib/badgeTips.ts`; the kit's portal `Tooltip`
closes on a press and on Escape and stays inside the window ([design-system](../pages/design-system.md));
main rounds `usage` to whole percents so a drift does not re-send the status.

Second review: the review-limit sentence no longer sends the person to Needs you only; the Next chip
promises no start while Autopilot is paused, untrusted or signed out; the Autopilot line's tooltip no
longer repeats the line (it only explains a hold); the portal `Tooltip` shift works for `-end`
placements and re-measures while open, and Escape closes a hover-opened bubble.
