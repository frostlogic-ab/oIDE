## [2026-12-30] build | Setup is walked through from the first start to Autopilot, and explained in the guide

`e2e/setup-walkthrough.spec.ts` goes from a fresh profile through all six steps of [setup](../pages/setup.md#the-walkthrough), a project and its
five parts, to Autopilot on with its readiness panel: by keyboard only on the desktop, by touch at 390 px in the web app. It keeps a picture
per screen, which were held beside the design.

What it found, and is fixed: Settings took the focus out of a dialog opened right after a link to a block
([screen-settings](../pages/screen-settings.md)); First project's panel showed no focus; "No checks declared", "not set" and a board's "No cards"
were under 4.5:1; the page of setup shifted when a scrollbar showed; what a person said stood on the left; the setup list scrolled the project's name out of view.
A board made from the setup list now has a title filled in ([screen-artifacts](../pages/screen-artifacts.md#new-board-from-anywhere)).

The guide (`docs/site`) describes the first start as it is: Getting started has setup, skipping it and coming back, and a project's setup list; Settings
has Setup, Checks and the Setup command, and says that Allow Bypass is on by default for Claude Code. The orchestrator's feature files and examples answer "set up oIDE",
"what is left to set up" and "make this project ready for Autopilot".
