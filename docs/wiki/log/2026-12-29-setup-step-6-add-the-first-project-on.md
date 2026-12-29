## [2026-12-29] build | Setup step 6: add the first project on the page

Setup's First project step has the New project dialog's three ways in on the page, says what a project's settings ask for next, and goes on
to its setup list. With a project it shows how many of the five parts are set up. The tabs and panes moved out of the dialog into
`NewProjectWays`, which both draw.

Decision: a clone goes on when its page is left, instead of being cancelled, so that looking at another step loses no work. A toast says so
on leaving and when it ends, and the Clone tab shows the running clone again (`stores/cloning.ts`).

Telemetry: nothing new. `project_added`, `setup_step_done` and `setup_opened` already cover it.

Pages: [setup](../pages/setup.md), [new-project](../pages/new-project.md).
