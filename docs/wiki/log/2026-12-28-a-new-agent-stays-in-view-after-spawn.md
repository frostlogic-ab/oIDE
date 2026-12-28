## [2026-12-28] build | A new agent stays in view after Spawn on a phone

Card c_ynnwb9nzon. The Agents screen already scrolled to a new agent, but to its row in Queued. A moment later the agent started and
got a new row at the end of Working, which took the focus without a scroll. By touch the page now follows the first new agent to its
next step, until the person touches the page or the highlight ends (6 s). With a mouse nothing changes.
Pages: [screen-wall](../pages/screen-wall.md#the-line-on-a-phone), [screen-spawn](../pages/screen-spawn.md#on-a-phone),
[phone](../pages/phone.md). Test: `e2e/phone-spawn.spec.ts`, with 14 agents.
