## [2026-12-29] build | Held messages outlive a restart

A message sent to an agent that waited in the queue was only in memory: after a restart of oIDE the agent started without it, and nothing said so.
What `Supervisor.send` holds is now saved on every change (`EventSink.saveHeld`, table `held_messages`, migration 25) and given back by `restore()`
(`RestoreEntry.held`): after the goal, in order, with kind and attachments, once. It covers every held message, so also those of an agent that was
paused or starting, which gets them at its next start. A table of its own, not a column of `agents`: attached images would be written again with
every summary. Notes from other agents (`riders`) are still in memory only. No telemetry: it answers no product question.
Updated [agent-supervisor](../pages/agent-supervisor.md) and [storage](../pages/storage.md).
