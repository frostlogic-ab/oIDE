## [2026-12-29] build | Files attached to a goal survive a restart before the agent starts

An agent that waited in the queue over a restart, or was stopped, paused, archived or failed before its first launch,
started with its goal but without the files attached to it, and nothing said so. They are now saved at the spawn in their
own table (`goal_attachments`, migration 27), given back by restore and unarchive, and deleted once the goal was sent.

Main also saves which of the files the person picked: only those may be copied after a restart, for that agent's first
launch only, and the session's list of picked files does not grow. A file that is gone or cannot be read now fails the
start with an error that names it; Resume tries again. Migration 26 was left to a change made at the same time. See
[agent-supervisor](../pages/agent-supervisor.md) and [storage](../pages/storage.md).
