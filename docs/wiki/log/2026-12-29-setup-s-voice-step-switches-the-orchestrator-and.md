## [2026-12-29] build | Setup's Voice step switches the orchestrator and voice on with one button

Step 3 of [first-run setup](../pages/setup.md#voice): Set up voice saves `orchestrator.enabled`, starts the orchestrator and starts the
download of both voice models. Cancel undoes both, also after the person left the step and came back. A cloud voice switches on with its
key, and "I'd rather type" switches the orchestrator on without voice and takes back the voice offers for the session.
Two choices of its own: "I'd rather type" acts when picked, as in the design, so it is off without an agent CLI like the buttons; and when
the CLI in Settings cannot start here and another can, the orchestrator is saved on that one.
