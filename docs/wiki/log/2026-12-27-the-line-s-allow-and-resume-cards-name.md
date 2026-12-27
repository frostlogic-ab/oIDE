## [2026-12-27] build | The Line's Allow and Resume cards name their agents and the error

The cards said "3 agents carry on." and "1 stopped with an error", so before pressing Resume a person had to search the columns
for which agent and which error. See [screen-wall › What clears the most](../pages/screen-wall.md#what-clears-the-most).

- Allow, Resume and plan limit cards name their agents ("A, B and 2 more carry on."), and a click on a title opens that agent in Focus.
- The card for agents that stopped with an error shows the error's first line, with several agents only when they share it.
- The error is untrusted text: plain, at most 200 characters, two lines on the card. A long title is one line, so the buttons stay in the card.
- No new telemetry: opening an agent from its title is not an answer, so it sends no `wall_line_answered`.
