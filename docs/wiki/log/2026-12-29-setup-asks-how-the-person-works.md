## [2026-12-29] build | Setup asks how the person works

Step 1 of first-run setup has its four questions: subscriptions (and more than one Claude account), how agents should work, how
finished work should land, and what matters more. Each answer is saved at once with `setup.update` and only makes suggestions:
no setting changes. Answers are saved one after the other and shown before main replies, because the subscriptions are saved as
a whole list: a second tick built on an old list would have dropped the first.

No new telemetry: `setup_step_done` already covers the step, and an answer is never sent.

Page: [setup](../pages/setup.md#how-you-work).
