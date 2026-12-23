## [2026-12-23] build | The orchestrator follows the person's topics

The orchestrator notes when the person changes subject or goes back to one, with the silent tool `topic_set`
([orchestrator](../pages/orchestrator.md#the-persons-topics), [mcp-server](../pages/mcp-server.md)). oIDE keeps the 30 topics
used last and which parts of the thread belong to each, never what was said. The handover note gives the current topic's
lines, the thread's last reply and up to 8 other topics in a line each; `thread_search` takes a `topic`; and a new topic is the
third reason to renew the session, at 30,000 tokens above its start
([ADR 0066](../../adr/0066-renew-the-orchestrator-s-session-with-a-note.md), amended; `orchestrator_session_renewed` gains
`topic`). Manual eval on a real CLI: a change, an aside, a return and two in one message right in 4 runs of 4.
