## [2026-12-12] build | Composer attaches several artifacts to one message

The Attach artifact picker moved out of Focus's `Composer.tsx` into the shared
`components/ArtifactPicker.tsx` and now ticks several artifacts at once: a filter field, a
multi-select listbox (Space ticks, Enter attaches, Esc returns focus to the trigger), Attach N and
Cancel. `exclude` hides what is already attached and the host's own artifact; `max` disables the other
rows at the per-message limit (`MESSAGE_ARTIFACT_LIMIT`, 10) with the note "Up to 10 artifacts per
message". The composer keeps a list of artifacts as removable chips and sends them as one `artifact`
message with `artifactIds` in the order picked. In the artifact Agent panel the conversation's own
artifact is never offered. The start composer and Plan with an agent can reuse the picker next.
Pages: [screen-focus](../pages/screen-focus.md), [screen-artifacts](../pages/screen-artifacts.md).
