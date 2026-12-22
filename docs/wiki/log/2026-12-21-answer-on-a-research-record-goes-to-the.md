## [2026-12-21] build | Answer on a research record goes to the question

The strip's **Answer** did nothing visible when the Agent panel was already open on the asking conversation: it only
selected that conversation and opened the panel. It also left a past conversation from History on screen.

Answer now makes a one-shot ask (`feedbackStore` `goToQuestion`) that the Agent panel handles once: it leaves a past
conversation and History, shows the asking conversation at its latest message, and focuses where the answer goes (the
question form's first control, the permission or plan prompt itself and never a button, or the composer with its
draft), with an accent outline for 2 s. The Focus components are unchanged. No telemetry event: this repairs an
existing button.

Pages: [screen-artifacts](../pages/screen-artifacts.md), [research](../pages/research.md),
[testing](../pages/testing.md).
