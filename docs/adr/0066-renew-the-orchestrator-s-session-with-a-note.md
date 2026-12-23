# ADR 0066: Renew the orchestrator's session with a note oIDE writes

- Status: accepted
- Date: 2026-12-23
- Departs from: ADR 0059, whose orchestrator is one CLI session resumed for as long as it exists

## Context
The person has one thread with the orchestrator and never starts a new chat. Behind it was one CLI session, resumed for
days. Nothing limited its context: with a 1M window the CLI does not compact by itself, and one reached 274,600 tokens.
Every model call reads all of it, and after a long pause the cache is gone, so one call writes all of it again (198,021
tokens once). Most of it is old tool answers that nobody needs any more.

## Decision
oIDE replaces the session itself, between two turns, and the person notices nothing. The agent, its id, its events and
the thread stay; only the CLI session behind them is new (`Supervisor.renewSession`). The new session's first message,
the person's or an event notice, starts with a handover note that oIDE writes from what it has in structured form
([orchestrator](../wiki/pages/orchestrator.md#the-handover-note)); anything older it finds with `thread_search`.

- **Too large**: above 100,000 tokens, at the first quiet moment (2 minutes since the person spoke or was answered);
  above 150,000, when the turn ends.
- **Cold**: idle for 60 minutes, so the cache is probably gone and a small session costs less than writing the old one.
- **Another topic**: the turn that began one ended at least 30,000 tokens above the session's start. Most of the context is
  then about something else (amendment below).
- **Never** while anything is under way: a turn, waiting words, a prompt, a countdown, a drive, a background subagent or
  command, or the person talking. At most once in 10 minutes, except above 150,000.
- **Against the start size**: the session must have grown by 20,000 tokens. A large contract or tool list comes back in
  every new session, so it can never cause renewal after renewal.
- The limits are constants (`RENEWAL`), not a setting: nobody should have to think about this.

### Compared with the CLI's `/compact`
- It reads the full context once more, which is the call we want to avoid, and most of all when the cache is cold.
- A model writes the summary, so it takes time and tokens, and what it leaves out is left to chance. The note is the
  same for the same thread, tested, and always has the last reply, the current plan step and the person's wishes.
- It differs per CLI: Claude Code has `/compact`, the others compact in their own way or not at all. A new session and a
  note work on all of them.

### Compared with one session per topic, shown to the person
- They would have to choose or name a topic before they speak, or correct oIDE's guess. By voice there is nowhere to pick.
- Requests cross topics ("and merge the login card too"), and each session would know half.
- It gives up the one thread that ADR 0059 promises. Topics shape the note instead, without the person seeing it (amendment 2026-12-23).

### Amendment 2026-12-23: the person's topics shape the note
- The orchestrator notes a change of subject itself (`topic_set`), silently. oIDE keeps which parts of the thread belong to
  which topic, never what was said ([orchestrator](../wiki/pages/orchestrator.md#the-persons-topics)).
- The note's last lines are the current topic's, with the thread's last reply always in; up to 8 other topics get one line,
  and going back to one gives its last lines. Without any topic the note is as it was.
- A new topic is the third reason to renew. Only the context its first turn ended with counts: what comes later is about
  the new topic, and renewing would drop what the person is busy with.
- It stays one thread and one session at a time. A change the model misses falls back to the older behaviour: renewal by
  size or age, and the lines before it stay in the note.

## Consequences
- The orchestrator forgets the details of older turns unless it looks them up. The note covers the last 6 messages, the
  open plan, the running work and the wishes; a question about more costs a `thread_search`.
- The first call of a new session writes its base to the cache (about 30,000 tokens on Claude Code). The 20,000-token
  growth, the 10-minute gap and the limits keep that well below what it saves.
- The 60 minutes are a guess about the CLI's cache, which oIDE cannot see. Too early costs one base write, too late one
  full write.
- A message sent straight to the orchestrator's agent, not through `OrchestratorService`, would open the new session
  without the note; the note then comes with the next one.
- `orchestrator_session_renewed` counts renewals and failures; `orchestrator_turn`'s context bucket shows whether it works.
