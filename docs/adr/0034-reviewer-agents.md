# ADR 0034: Reviewer agents give an independent, read-only verdict

- Status: accepted
- Date: 2026-12-01
- Departs from: the build brief, where only the user reviews an agent's work (Review: comments, Send
  feedback, Merge); extends ADR 0027 (agents started by oIDE are ordinary agents with main deciding every field)

## Context
An agent that says "all checks passed" is grading its own work. The user reads the diff in Review, but
a second pair of eyes that did not write the change catches bugs the builder is blind to: the builder
shares its own assumptions, and often its own tests. The "Adversarial review" technique (a subagent
inside the builder's session) exists, but it runs in the builder's context: it has seen the builder's
reasoning, can be steered by it, and its answer comes back as one more tool result.

A reviewer must be independent (a separate agent, a separate session, no memory of the builder's
thinking), must not be able to change the code it judges, and must not need a person to answer
prompts. It also reads text that other people and agents wrote (the diff, the card, the builder's
summary): that text is untrusted (SEC-26).

## Decision
- A reviewer is an ordinary oIDE agent (the user's own `claude` CLI, queued behind Max running on the
  builder's account, visible on the Wall) with a new kind: `AgentSpec.reviewOf` = the builder's id
  (`AgentSummary.reviewOf` too). Only main's `ReviewerService` sets it. `agents.spawn` from the renderer
  and `agents_start` refuse a spec with `reviewOf`; `AgentsService.spawn` accepts it only with its
  internal `reviewer` option and only for a shape main fixes: a trusted project, `worktree-from-main`
  with `baseRef` = the builder's branch, mode `default`, one attempt, no artifact, no `startedBy`, no
  techniques, no extensions, Claude Code.
- **Request a review** (Review, `review.requestReview`; `review.reviewerState` says whether it can start
  and why not) starts one. It is refused unless the builder has its own branch and worktree (not the
  project folder, not an artifact agent), runs on Claude Code, sits in a trusted project, is not working,
  has changes, and has no live reviewer. Main first commits the builder's pending files
  (`GitService.commitForReview`, under the same per-agent lock as Merge and Open PR), so the branch holds
  what Review shows.
- The reviewer's first message is built in main: the task the builder was given, the linked board card,
  the builder's own summary and the checks it says it ran, the checks oIDE measured, then the rubric
  (does it do what was asked; bugs and regressions with a concrete failing input; security; missing
  tests; changes outside the task; anything that weakens a test, check or lint rule; no style remarks).
  Every block that came from an agent, a card or the repo is wrapped in a labelled `<data>` block, with
  the closing tag neutralised and a length cap, and the message says to treat it as data.
- The model is Settings › Agents › Verification › Reviewer model (`agents.verification.reviewerModel`),
  else the lead model of the project's default preset. The reviewer is a single-model agent on the
  builder's account; its title is "Review: <builder title>".

### Read-only, in layers
No single layer is trusted; each assumes the one before it failed.
1. **The tools that exist.** `--tools Read,Grep,Glob,ToolSearch` (when the CLI has `--tools`; otherwise
   the launch warns and layers 2 to 5 carry it).
2. **The allow list.** Only those four and `mcp__oide__review_diff` / `mcp__oide__submit_verdict` are
   pre-allowed. No project `.oide/permissions.json` rule, no Settings "always allowed" rule, no extension
   tool is added.
3. **The deny list.** `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Bash`, `PowerShell`, `WebFetch`,
   `WebSearch`, `Agent` and `Task` are disallowed, on top of the user's own deny rules.
4. **Automatic deny.** A reviewer runs in the manual mode only (a mode change is refused, Bypass is never
   offered). Whatever still reaches a permission prompt is denied at once by the supervisor
   (`REVIEWER_DENY`) with no prompt to a person: a reviewer never waits for anyone.
5. **A throwaway worktree.** It works in its own worktree of the builder's branch, not the builder's
   worktree and never the project folder. Main deletes the worktree and its branch when the review ends.
6. **No project or user configuration.** `--setting-sources user --strict-mcp-config` always: the repo's
   `.claude/settings*` (hooks, allow rules) and `.mcp.json` are not loaded, and the only MCP server is
   oIDE's. No extension or custom MCP server, no setup script (`.oide/setup` never runs for a reviewer),
   no techniques, no `agents_start`.
- oIDE's MCP server lists a reviewer only `permission_prompt`, `review_diff` and `submit_verdict`, and
  refuses every other oIDE tool on the call (a tool can be called without being listed). Ordinary agents
  are refused `review_diff` and `submit_verdict`. Main checks every reviewer tool call against
  `reviewOf` again: only the reviewer oIDE started for that builder, while its review runs.

### The verdict
- `submit_verdict {verdict: pass|fail, summary, findings[]}`, accepted once. A finding has `severity`
  (blocker, major, minor), `body` and optionally `path`, `line`, `side`. Any blocker or major finding
  makes the recorded verdict `fail`, whatever the reviewer said (`normalizeVerdict`). At most 50
  findings, bodies capped at 4000 characters, summary at 8000.
- Placement: a finding on a line in the diff becomes an inline review comment on the builder; a line
  that is not in the diff becomes a comment on the file; no path, or a file outside the diff, is
  appended to the verdict summary. Comments carry `author: 'reviewer'` and the severity (store
  migration 5). Send feedback prefixes them "Reviewer (<severity>): ".
- The verdict is stored on the builder (`AgentSummary.reviewVerdict`: result, summary, counts by
  severity, the reviewer's id, a fingerprint of the work it saw, the trigger). The fingerprint (branch
  tip plus a hash of uncommitted changes) lets Review say "Changed since this review".
- A reviewer that ends its turn without a verdict is nudged once, then the review ends with no
  verdict and a warning toast. A message to the builder or Stop on either agent cancels the review. When
  it ends, the reviewer is archived (reason `completed`) and its worktree and branch are deleted; the
  transcript stays in Archived. After a restart, reviewers left over are archived, never resumed. A
  reviewer's turn ending does not notify.

### What a verdict means, and what it does not
- It is one more independent opinion, next to the builder's own summary and the measured checks. It
  does not replace reading the diff, the user's judgement, or CI.
- **A verdict alone never merges, pushes or approves anything.** Merge and Open PR work exactly as
  before. The verification gate ([ADR 0035](0035-verification-gate.md)) weighs the verdict (trigger `gate`); the user still decides.
- A reviewer can be wrong, and it can be misled. The diff, the card, the builder's summary and every
  file it reads are untrusted input; a prompt injection in them may make a review dishonest (a "pass"
  for a harmful change, or a "fail" with invented findings). The contract and the `<data>` blocks
  reduce that, they do not remove it. That is why the reviewer holds no write, run or network tool: a
  successful injection can distort a verdict but cannot change the code, leak files out, or start
  anything.
- Untrusted projects never get a reviewer (workspace trust: nothing of an untrusted repo is given to an
  agent beyond what the user chose).

### Why Claude Code only for now
Layers 1 to 4 rely on Claude Code's `--tools`, allow and deny rules and `--setting-sources`. A
reviewer on Antigravity (ADR 0030) would need its read-only behaviour checked against real `agy`
recordings (tests replay real recordings only, never invented CLI behaviour), and that has not been
done. A review of an Antigravity builder is refused ("Reviews of Antigravity agents are not available
yet"), and a reviewer always runs on Claude Code. Other CLIs need their own decision.

## Alternatives considered
- **The in-session "Adversarial review" technique (a subagent of the builder).** Cheap, but it shares
  the builder's session, has seen its reasoning, and a builder that wants a pass can steer it. Kept as
  a technique; it is not independent.
- **A reviewer that works in the builder's worktree.** No copy to make, but a read-only mistake would
  touch the builder's files and index, and the builder's tooling (watchers, dev servers) would see
  a second process in its folder. A throwaway worktree costs a checkout and removes that class of risk.
- **A reviewer that may run tests (Bash with an allow list).** More useful findings, but every shell
  rule is a way out of "read-only". The measured checks are given to it as data instead; running the
  checks stays a job for the builder and the gate.
- **A direct API call to a model with the diff.** Forbidden: every model call goes through the user's
  own CLI (hard rule 4).
- **Letting the reviewer comment through the existing review comments API.** Would need a write
  channel from the agent to oIDE with paths and lines it chooses; one verdict call, validated and placed
  by main, is smaller.

## Consequences
- A review costs a full agent run on the user's plan, queued like any agent under Max running. It is
  only started by a click (`manual`); `gate` is reserved for the verification gate.
- The Wall shows the reviewer while it runs (badge "Reviewer", naming the builder); the builder's tile
  shows "Review: pass" or "Review: fail · N findings".
- Telemetry `review_agent_run` (trigger, outcome pass / fail / no_verdict / cancelled / error, findings
  bucket): never the title, goal, summary, finding text or paths.
