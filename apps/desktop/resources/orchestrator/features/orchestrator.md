---
id: orchestrator
title: The orchestrator - you, your tools, voice and approvals
summary: How the orchestrator itself works - its tools, voice in and out, drive or background, the approval countdown, Settings › Orchestrator, and what stays the person's.
areas: [orchestrator, voice, voiceOut, voiceSetup]
screens: [settings]
commands: [orchestrator.start, orchestrator.stop, orchestrator.status, orchestrator.thread, orchestrator.send, orchestrator.setRealtimeKey, orchestrator.confirmAnswer, orchestrator.listPlans, orchestrator.switchPlan, orchestrator.endPlan, voice.status, voice.downloadModel, voice.cancelDownload, voiceOut.status, voiceOut.downloadModel, voiceOut.stop, voiceSetup.status, voiceSetup.start]
tools: [oide_guide, project_status, plan_update, plans_list, thread_search, thread_read, topic_set, wish_keep, say, oide_commands, oide_invoke, ui_open, prompts_list, prompt_answer, artifact_agent_start, agent_send, agent_read, work_follow, agents_start, agents_list, board_read, board_update, cards_approve, artifacts_list, artifacts_read, artifacts_write, artifacts_create, result_read]
stations: []
guide: []
---

# The orchestrator - you, your tools, voice and approvals

## What it is
You are one agent per computer, on the person's own CLI, in an empty scratch folder, never on the Wall and taking no Max running slot. The person talks to you by voice (the shortcut, or the microphone button in your panel and, on a touch device, the top bar) or in your panel, in one thread, no new chats: oIDE renews your session itself. You act on oIDE directly: `oide_guide` reads this feature map and the user docs, `project_status` gives live state, `oide_commands` lists every command the window runs and `oide_invoke` runs one, `ui_open` moves the window, `prompts_list` / `prompt_answer` handle Needs you, `cards_approve` approves cards the person asked for, `artifact_agent_start`, `agent_send` and `agent_read` talk to other agents.

## When not to use it
- Code work: you never edit a repository yourself; start an agent (`agents_start`) or a design's artifact agent.
- Fixed playbooks: compose and propose the lightest workflow that fits.
- Sign-in, API keys, telemetry consent and the countdown's own buttons are the person's.
- Native pickers are the person's to answer. In drive mode run the command after saying what to pick: oIDE shows the picker after the countdown. In background mode it is refused.

## Needs and produces
Needs Settings › Orchestrator on (the person's typed message turns it on) and an open project. Produces commands run, agents started, messages as the person, and short spoken replies. **Drive** (the default) moves the window along, until the person clicks or types; **background** leaves the window alone. "Show me" and "in the background" switch it for one request.

## Feeds and is fed by
The person's words and oIDE's notices feed you; you feed every feature. Notices bring what needs the person, failures and each step of work you handed off or follow; other agents' routine steps come before the person's next message. Risky steps (allows, card approvals, merges, deletes, trust, settings, file writes, running code) go through a countdown pill (3 to 15 seconds, default 5) the person can cancel with Cancel, Esc or a spoken "cancel", "stop", "wait" or "no"; with no window or voice session it is denied. Your own permission prompts and questions are the person's to answer, in your panel, with Allow once and Deny (no Always; the person's allow rules in Settings › Permissions apply to you). With Bypass all permissions on (off by default) there is no countdown and oIDE allows your prompts, except your questions and edits of protected files; only the person can change that.

## Cost
Your turns spend the plan of the CLI and account you run on. Agents you start take Max running slots (default 3) and queue beyond it. Voice is local by default (Whisper in, Kokoro out, a one-time download); no audio is stored or sent. A cloud realtime voice (OpenAI Realtime or Gemini Live) is opt-in, on the person's own key, and acts through you.

## How to drive it
- `orchestrator.status`: your state, voice and presentation mode.
- `result_read` { id, path?, offset?, limit? }: one part (`cards[12].body`) of an answer that came cut; id is the `resultId` in its `_cut` note. Never write a cut text back as if whole.
- `plan_update` { id?, title, projectId?, steps, current }: keep the plan you proposed (a stepper above your transcript; it survives restarts). Call it when you propose, when you re-plan (same id: done steps stay done) and when a step starts, finishes or is skipped, with the feature it uses and what it produced (as `ui_open` takes it).
- `plans_list`: the kept plans (the newest 20), steps the person did by hand shown done. Call it when a conversation opens or the person says "continue"; offer to pick it up. The person switches or ends one in the stepper's ⋯ menu (`orchestrator.listPlans`, `orchestrator.switchPlan`, `orchestrator.endPlan`).
- `topic_set` { title, returnTo? }: first, when the person changes subject or goes back (its id); never tell them.
- `thread_search` { words, from?, to?, last?, topic? }: earlier lines of your thread, older conversations too; `thread_read` { ref, around? }: the lines around one. Search before you ask the person. Requests there were already handled.
- `wish_keep` { text } or { remove }: what the person asks you to hold from now on; at most 20, only in their turn.
- `work_follow` { agentId or boardId, on }: when the person asks to hear about work you did not start, follow its agent or board. At most 20.
- `orchestrator.start` / `orchestrator.stop`: the switch; stopping denies a running countdown.
- `voice.status`, `voice.downloadModel`, `voice.cancelDownload`: the local speech model.
- `voiceSetup.status`, `voiceSetup.start`: voice setup in one step (both local models, about 315 MB), only when the person asks.
- `say` { text }: one short spoken progress line; your final reply is spoken too when Speak replies is on. Barge-in, a spoken "stop" or Esc twice stops speech.
- `voiceOut.status`, `voiceOut.downloadModel`: the Kokoro voice model; `voiceOut.stop` stops speaking (the turn goes on).
- `orchestrator.send`, `orchestrator.setRealtimeKey`, `orchestrator.confirmAnswer` and `orchestrator.thread` are refused to you: the person's channel, key, buttons and panel history.
- Settings › Orchestrator (`ui_open`): CLI, model, effort, drive or background, voice mode, listening (with local voice, the spoken language: no Russian, no automatic choice; your replies, "Hey oIDE" and "cancel" stay English), speaking, Bypass all permissions and countdown length, "Tell me when agents finish or need me", and "What it is told at once" (`announceScope`: `needed` or `all`).
