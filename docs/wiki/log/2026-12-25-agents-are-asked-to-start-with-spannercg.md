## [2026-12-25] build | Agents are asked to start with SpannerCG

2 of 71 Autopilot agents called SpannerCG, although all of them had it. Its text stood at the end of the system prompt and said what the tool is, not when to use it.
Placement is the likely cause, not a proven one; the next 20 Autopilot agents after the release are counted.

- The goal of an Autopilot agent asks for `spannercg_explore` first (`CODE_INDEX_LINE`), when the agent gets the tool and the project is `ready` or `shared`.
- SpannerCG's `instructions` now say to call it before the first search or read. They are left out for a project that is not `ready` or `shared`, or with `spannercg_explore` turned off.
- What built-in extensions say goes first in the system prompt on Claude Code, Antigravity and Codex, before the contract and techniques.
- An agent started while a routine sync waits or runs (`busy`) gets neither text.

No new telemetry: the count comes from the local `events` table. See [autopilot](../pages/autopilot.md#the-start) and [extensions](../pages/extensions.md).
