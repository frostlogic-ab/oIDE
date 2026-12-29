# ADR 0070: First-run setup

- Status: accepted (what setup remembers is built; its screens follow)
- Date: 2026-12-29
- Departs from: the build brief, which has no first run; builds on ADR 0011 (the privacy question) and ADR 0039 (Autopilot)

## Context
A new person starts oIDE on an empty Agents screen. To get to Autopilot they must sign in to an agent CLI, turn on the
orchestrator, know which settings fit them, and give a project checks, a way to land and a board. Nothing leads them there.
The design "First-run setup wizard" does, in six steps that can each be skipped: How you work, Agents, Voice, Suggested
settings, Vault, First project. Its Decisions tab asks eight questions. All eight are decided as it recommends.

## Decision
1. **Setup fills the window.** On a first start there is nothing behind it to work with, and voice and sign-in need the
   room. Coming back opens the same screen. Not a dialog over Agents: the sign-in terminal and the system's questions
   would stack on it.
2. **It only suggests, and one button uses all suggestions.** Answers never change a setting. Each suggestion gives its
   reason; the person takes them one at a time or all at once. The reviewer and a fourth agent use more of a plan, so they
   are never switched on unasked.
3. **Sign-in says "not checked" until an agent has run.** oIDE cannot know before (it never reads credentials), and the
   first voice answer proves it. No button that runs a prompt only to check.
4. **Push to talk stays Ctrl Space, with Change beside it.** macOS can use Ctrl Space to switch the keyboard language. It
   is to be tested on a Mac before the voice step is built; this has not been done yet.
5. **A project is set up from a list on top of its settings.** Trust, dependencies, checks, landing and a board, for the
   tenth project as for the first. No second wizard that repeats settings which already have a page.
6. **Autopilot goes on while something is missing, and readiness opens.** As today: only an untrusted project or a board
   without a queue keeps the switch off. Missing checks do not, so work can reach the person untested.
7. **The privacy question waits until setup closes.** It is unchanged otherwise. It is no step of setup, which would mix
   consent with preferences.
8. **People who already use oIDE get Settings › Setup and a line in What's new.** Setup never opens by itself for them, and
   does not show in their status bar unless they switch that on.

What setup remembers is main's, in the `ui_state` table, so every window and browser tab shows the same
([setup](../wiki/pages/setup.md)):

- **A profile is new or not, decided once.** It is `fresh` when oIDE never recorded a version for What's new and nobody used
  it (no project, privacy question never shown). The answer is stored and never worked out again.
- **Setup opens by itself once.** Main gives the claim to the first window that asks. A new profile that somebody works with
  by the next start, before any window asked, no longer gets it: this is the case for people whose first version had the
  record but not yet the screens.
- **The orchestrator may read and change the answers**, as the person can. It cannot claim the opening, which is a window's.

## Consequences
- Whether a step is done is read from the real settings, CLIs, Vault and projects, not from this record. Only the questions
  and the suggestions count as done once the person went through them.
- A value this version does not know is dropped and the rest stays, so going back to an older oIDE costs at most an answer.
- Nobody is taken for new by mistake after a damaged record: What's new has recorded a version by then.
- Before consent no setup event is sent, so people who answer the privacy question with no, or only after setup, are not in
  the numbers of their first setup.
