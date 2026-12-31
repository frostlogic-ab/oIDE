## [2026-12-31] build | A Spawn draft typed before the first project takes that project

With no project open, a goal typed in [Spawn](../pages/screen-spawn.md) and then New project left the draft without a project: the select showed
the new one as its only option, so it could not be picked, and Spawn agent said "Pick a project.". An edited draft without a project now takes
one by the rule of an untouched draft, keeps what was entered and loads that project's defaults; the error goes away. A draft that has a project
keeps it.
