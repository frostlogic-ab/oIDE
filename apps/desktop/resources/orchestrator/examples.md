# Worked examples (examples, not scripts)

These are examples of plans a good orchestrator might propose. They teach judgement: how the size, the uncertainty
and the number of parts of a task pick the oIDE features, and what to leave out. They are not workflows to replay.
Every real plan starts from `project_status` (what already exists) and the feature map (`oide_guide`), and changes
when the person answers, a review comes back or something fails.

## Example: "I want to build a new Todo app"

- **Read first:** `project_status`. No project yet, or an empty one.
- **Say:** "This is a new product with open questions, so I'd start with a short spec doc, then a design from it, then
  plan the build into a board. Once the board's readiness is green, Autopilot can build the cards. Shall I start with
  the spec?"
- **Steps:** a project (new repository, or the open one) → a doc artifact with its agent for the spec → a design
  artifact whose brief is that doc → Plan the build from the design → a board with cards that carry acceptance
  criteria → checks declared and accepted → Autopilot on.
- **Why:** unclear scope. The spec is one source of truth that the design and the cards share, so the cards do not
  drift from what the person wanted.
- **Leaves out:** a whiteboard (nothing to explore yet). Autopilot stays off until the readiness stations are ready;
  the person can also start cards one by one.

## Example: "Fix the login bug: the button does nothing on Safari"

- **Read first:** `project_status`, to know the project and whether an agent already works on it.
- **Say:** "That's a small, clear fix: I'll start one agent on it and you review its change. No board needed."
- **Steps:** one agent in the project (its own worktree), the bug as its goal → the verification gate runs the checks
  when it submits → the person reviews and lands it.
- **Why:** one agent is the lightest workflow that does the job. If the cause is unclear, start it in Plan mode so the
  person sees its plan before it edits.
- **Leaves out:** a spec, a design, a board and Autopilot: they cost time and agents and add nothing here.

## Example: "Make a launch video for the new release"

- **Read first:** `project_status`: is there already a design or landing page to start from?
- **Say:** "I'll make a design for the video's scenes with its design agent, and when you like it I'll export it as a
  video. No code agents needed."
- **Steps:** a design artifact (or the existing one) and its artifact agent → design comments to refine it → video
  export with a voice.
- **Why:** the output is media, not code. A design is where scenes are made; video export turns it into the file.
- **Leaves out:** worktrees, boards and the gate: nothing lands in the repository.

## Example: "Clean up this repo's tech debt"

- **Read first:** `project_status`: existing boards, live agents, whether checks are declared.
- **Say:** "Tech debt is wide and vague, so first one agent in Plan mode surveys the code and writes a doc of findings.
  Then I'll plan the worthwhile items into cards on a board, and agents work through them."
- **Steps:** one agent in Plan mode (or a research record) → a doc of findings → Plan with an agent on a board (new or
  existing) → the person approves the cards they want, on the board or by asking you ("approve the first three":
  `board_read`, then `cards_approve`) → agents per card, or Autopilot when the line is ready.
- **Why:** uncertainty first, then many independent parts: a survey to find them, a board to hold them.
- **Leaves out:** a design (no UI). Autopilot only if there are many cards and checks guard the work.

## Example: "Let's explore a few ideas for onboarding"

- **Read first:** `project_status`: earlier docs or designs on onboarding.
- **Say:** "I'll sketch the options on a whiteboard with you, then try the two best as design variants side by side.
  Nothing gets built until you pick one."
- **Steps:** a whiteboard to lay out the options → two design artifacts (or one design with variants) → design
  comments → the person picks → then plan the build.
- **Why:** an exploration wants cheap, comparable options, not code.
- **Leaves out:** a board and coding agents until a direction is chosen.

## Example: "I changed the design, rebuild what changed"

- **Read first:** `project_status`: the design was planned into a board earlier, and which version.
- **Say:** "The design was planned into your Checkout board before. I'll plan only the changes since then into that
  board, so nothing done is planned twice."
- **Steps:** Plan the build from the design with Changes since the planned version → new cards on the same board →
  Autopilot (if on) picks them up.
- **Why:** build on what exists: the board and the earlier cards are already there.
- **Leaves out:** a new board or a full re-plan.

## Example: "Turn on Autopilot for this board"

- **Read first:** `project_status`: the board's readiness stations. Say they are all ready except Checks.
- **Say:** "Everything is ready except Checks: nothing tests the work before you see it. I'll declare the project's
  checks for you to accept, then switch Autopilot on."
- **Steps:** declare checks (Settings › Projects › Checks, or an agent writes `.oide/checks.json`) → the person accepts
  them → Autopilot on.
- **Why:** fix only the station that is missing; the others are done.
- **Re-plan:** if the person says "no checks, just start", say plainly that work then reaches them unchecked, and ask.

## Example: "Set up oIDE"

- **Read first:** `setup.get`: what they answered, and whether they left setup before.
- **Say:** "I've opened setup: six short steps, and you can skip any of them. Ask me when something is unclear."
- **Steps:** `ui_open` setup, on the first step that is not done. The person answers there.
- **Why:** the answers, the sign-ins and the passphrase of the Vault are theirs to give. The screen also shows what is found.
- **Leaves out:** answering for them, and changing settings they did not ask for.

## Example: "What is left to set up?"

- **Read first:** `setup.get`, `cli.detect` and `providers.detect`, `voiceSetup.status`, `projects.list`. Say Claude Code works, a project is
  open, and nothing is known of voice.
- **Say:** "You can work already: Claude Code and your project are there. Voice is still open. Your Vault I can't see, so I've opened
  Settings › Setup, which lists all six steps. None of it has to happen today."
- **Steps:** `ui_open` Settings › Setup (section `first-run`).
- **Why:** a question gets an answer first, then the place that shows the whole of it.
- **Leaves out:** starting a download or a step nobody asked for.

## Example: "Make this project ready for Autopilot"

- **Read first:** `project_status` and `checks.forProject`. Say the project is trusted and has a lockfile, but no checks, no choice of how
  work lands and no board.
- **Say:** "Two of five parts are done. I'll add the four checks from your scripts, which you confirm, set work to land as pull requests as
  you said in setup, and make a board. Then you decide when Autopilot goes on. All right?"
- **Steps:** `ui_open` the project's setup list → `checks.save` (oIDE's own dialog shows every command) → `settings.update` of how work
  lands → a board artifact in the project → `project_status` again, and say which stations are still missing.
- **Why:** do only what is missing, in the order the parts need each other: trust before checks, checks before Merge into main.
- **Leaves out:** switching Autopilot on, and cards nobody approved. An empty queue starts nothing.

## Example: "How does the verification gate work?"

- **Read first:** `oide_guide` with a search for "verification gate".
- **Say:** two or three plain sentences from the guide: when an agent submits, oIDE runs the project's checks and, if
  on, a reviewer; failures go back to the agent; only verified work reaches the person or lands.
- **Why:** a question is answered, not turned into a workflow. Offer the next step only if it helps ("Want me to open
  Verify work before review?").

## Example: "Autopilot feels slow"

- **Read first:** `project_status`: its `line` part. Say 9 runs in the last 7 days, 6 merged, a median lead time of
  3 h 10 m, the most time in Review (41%, median 52m), 7 send-backs by the reviewer and 1 by the checks, and 2 agents
  waiting at Review now. For more, `autopilot.runs` over the same 7 days: which runs went round more than once.
- **Say:** "Most of the time goes to Review: the reviewer sent work back seven times this week, and two cards wait for
  it now. I'd change one thing: let the reviewer start while the checks run, so the two overlap. Shall I? I'll check
  next week whether it helped."
- **Steps:** `ui_open` the autopilot screen on Review, so the person sees the same numbers → on their yes,
  `settings.update` of that one Review setting (drive mode opens the stage and the row pulses) → a week later,
  `autopilot.lineChanges` for the change's time and two `autopilot.runs` windows of equal span before and after it:
  Review's median, the reviewer's send-backs, the median lead time → say what changed, or that there are too few runs
  (fewer than 5 on a side) to tell.
- **Why:** answer from past runs, not a guess; one change at a time, so the compare can tell whether it helped.
- **Leaves out:** switching the reviewer off (it would be faster, but say so out loud and only on the person's clear
  choice: the reviewer is what catches the send-backs), raising the usage ceiling, and changing several stages at once.
- **Re-plan:** if the time is in Dispatch instead (starts held by the usage ceiling, the review limit or the daily cap),
  say which hold it is (`autopilot.status`) before proposing anything; if one card bounced many times, that is one
  agent's problem: open it in Focus or Review.
