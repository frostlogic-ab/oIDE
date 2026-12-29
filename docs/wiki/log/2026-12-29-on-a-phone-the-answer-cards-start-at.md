## [2026-12-29] build | On a phone the answer cards start at the first one until the person swipes

Board card c_h0nbmo8izy. At 360 x 800 a question came first and three requests after it, and without a swipe the row showed the
question, now its last card. Confirmed in Chromium: scroll snapping keeps the snapped card in view when others come in before it (the
same row without snapping stays at its start; `overflow-anchor: none` changes nothing).

`AnswerStrip.tsx` puts the row back at its start when the cards change, unless the last scroll event left it away from there. After a
swipe the snapping does the rest, as before. `e2e/phone-line.spec.ts` no longer sets `scrollLeft`, and swipes by touch: a card that
comes in before the one in view, and one answered in the middle of the row. Page: [The Line on a phone](../pages/screen-wall.md#the-line-on-a-phone).
