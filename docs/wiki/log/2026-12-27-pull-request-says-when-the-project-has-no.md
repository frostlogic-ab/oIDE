## [2026-12-27] build | Pull request says when the project has no remote

Settings › Projects › How work lands asked `git.prAvailable` without the project, and only once Pull request was chosen, so
a project without a git remote looked fine and failed when work was finished. Now the option gives this project's own
reason before it is chosen too ([screen-settings](../pages/screen-settings.md)).

- Without a remote, both ways forward stand under the option: `git remote add origin <url>` with Copy, or Merge into main
  with And push main turned off.
- `git.prAvailable` answers `missing: 'remote' | 'gh'` with a no, so the screen compares no texts.
- The answer comes from `stores/prAvailability.ts`, which asks again when the window gets the focus back: a remote added in
  a terminal clears the message.
- No new telemetry: the landing choice is already counted, and a shown hint answers no product question.
