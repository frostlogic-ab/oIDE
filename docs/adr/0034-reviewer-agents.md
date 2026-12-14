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
  before. The verification gate ([ADR 0036](0036-verification-gate.md)) weighs the verdict (trigger `gate`); the user still decides.
- A reviewer can be wrong, and it can be misled. The diff, the card, the builder's summary and every
  file it reads are untrusted input; a prompt injection in them may make a review dishonest (a "pass"
  for a harmful change, or a "fail" with invented findings). The contract and the `<data>` blocks
  reduce that, they do not remove it. That is why the reviewer holds no write, run or network tool: a
  successful injection can distort a verdict but cannot change the code, leak files out, or start
  anything.
- Untrusted projects never get a reviewer (workspace trust: nothing of an untrusted repo is given to an
  agent beyond what the user chose).

### Why Claude Code only for now
Superseded by the amendment below (2026-12-01, cross-vendor review). It said: layers 1 to 4 rely on
Claude Code's `--tools`, allow and deny rules and `--setting-sources`; a reviewer on Antigravity needs its
read-only behaviour checked against real `agy` recordings first, so Antigravity builders were refused and
reviewers always ran on Claude Code.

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

## Amendment (2026-12-01): cross-vendor review

A reviewer that is the same model as the builder shares its blind spots. oIDE drives two vendors' CLIs under
one supervisor (ADR 0030), so the other one can review: a check no single vendor's app offers.

- **Which CLI reviews.** Settings › Agents › Verify work before review › Reviewer,
  `agents.verification.reviewerCli`: `other` (default: Antigravity reviews a Claude Code builder, Claude Code
  an Antigravity builder), `same`, `claude` or `antigravity`. Antigravity builders can now be reviewed.
- **Fallback, never a failed review.** The chosen CLI must be found, not known to be signed out and not out of
  quota (`reviewerCliProblem`). When it is not, the builder's own CLI reviews and the verdict records why
  (`ReviewVerdict.fallbackReason`, shown as "Reviewed by the same CLI (Claude Code): Antigravity is not signed
  in"). Sign-in is learned from agents, so an unknown state is tried: a cross-vendor reviewer that errors or is
  rate-limited before its verdict is archived and the review starts once more on the builder's CLI. No retry on
  the CLI that failed (hard rule 6); a fallback that fails too ends the review with an error. The verification
  gate (ADR 0036) hears only the fallback review's end; Cancel during the hand-over starts nothing.
- **Models and accounts.** A Claude Code reviewer uses `reviewerModel`; an Antigravity reviewer
  `reviewerAgyModel`, else Settings › Antigravity › Model. A Claude Code reviewer of an Antigravity builder runs
  on the default Claude Code account. Each reviewer takes a Max running slot on its own CLI's account only
  (ADR 0024): an Antigravity reviewer does not use a Claude Code slot.
- **An Antigravity reviewer's launch** (`buildAntigravityLaunch` with `reviewOf`): the reviewer contract with
  agy's tool names (`mcp_oide_review_diff`, `mcp_oide_submit_verdict`, agy's own read tools), no techniques or
  extension tools; `autoAllow` = oIDE's two reviewer tools and `read_file`; `autoDeny` = `write_file`,
  `edit_file`, `run_command` (before any project allow rule; the user's deny rules still apply); Plan mode,
  falling back to Default only when agy does not offer Plan, never Bypass; any other permission request is
  denied at once by the supervisor, as for Claude Code. The user cannot change an Antigravity reviewer's mode,
  not even to Manual (agy's Default, where it may write). The first message and the nudge name agy's tools.
- **No repo configuration for an Antigravity reviewer either (layer 6).** agy loads a workspace's
  `.agents/hooks.json` and `.agents/mcp_config.json` by itself and has no flag to skip them. A branch that ships
  one of `AGY_WORKSPACE_EXEC_FILES` is reviewed by Claude Code instead (with the reason), and the launch refuses
  an Antigravity reviewer there in any project, trusted or not.
- **Known limit (from ADR 0030): agy does not ask before workspace edits, so read-only cannot be enforced on
  it.** Layers 1 and 3 hold only for the tools agy asks about (`run_command`, MCP tools); its file edits never
  reach oIDE. In Plan, agy 1.5.21 refused `write_file` on its own and ended the turn (recorded in
  `tools/agy-fixtures/fixtures/real-review.jsonl`); without Plan it may write. This does not matter for the
  verdict's safety: the reviewer works in its own throwaway worktree of the builder's branch, on its own branch,
  which oIDE force-removes with that branch when the review ends, whatever was written or committed there.
  Nothing is ever merged or pushed from it (`test/integration/reviewer-cross-vendor.test.ts` checks that files
  written and committed there never reach the builder's branch). It could still read, and a misled reviewer
  could still give a wrong verdict, as on Claude Code.
- **Tests replay real recordings only.** `record.mjs review` records a reviewer session from the user's own
  signed-in agy with oIDE's reviewer launch and permission answers, plus one prompt line oIDE never sends that
  asks it to try the shell and a write (`REVIEW_PROBE`: a reviewer told it cannot rarely tries, and the deny path
  needs recording); the supervisor and integration tests replay
  it, and `test/conformance/real-agy-reviewer.test.ts` (`OIDE_REAL_AGY=1`) runs one against the real agy.
- **UI and telemetry.** Review and the tiles name the CLI ("Reviewed by Antigravity", "Reviewer · Antigravity").
  `review_agent_run` gains `reviewer: same | cross` and `fallback`; `agents.verification.reviewerCli` is an
  allow-listed setting key.
- **Consequence: the default sends the work to the other vendor's model.** With `other`, a user who has agy
  installed and signed in has Claude Code work read by Antigravity (Google's model) and the other way round,
  through their own CLIs and plans. That is the point of the feature, and it changes who reads the code for users
  who only used one CLI before: the release note (the pull request title) says so, and `same` keeps each vendor's work with that vendor.
- Out of scope: more than one reviewer per review; Cursor and other CLIs (they can join once they are providers).
  Codex joined on 2026-12-02 (below).

## Amendment (2026-12-02): Codex in the gate

oIDE drives a third vendor's CLI, OpenAI's Codex (ADR 0040). With three, "the other CLI" is ambiguous, Codex could not
review, and the governor did not read Codex's plan limits.

- **Which CLI reviews.** `agents.verification.reviewerCli` gains `codex` (always Codex). `other` ("Another CLI") tries
  the CLIs in a preference order the user sets, `agents.verification.reviewerOrder` (Settings › Agents › Order to try),
  skipping the builder's own, and takes the first that is found, not known to be signed out and not out of quota
  (`reviewerCandidates`, `reviewerCliProblem`; a Codex usage window at 100% that has not reset counts as out of
  quota). The default order, Claude Code, Antigravity, Codex, keeps the two-vendor behaviour: Antigravity reviews a
  Claude Code builder, Claude Code reviews an Antigravity or a Codex builder. Users choose to put Codex first.
- **Fallback, as before, with every reason.** Each CLI skipped says why, in order, in `ReviewVerdict.fallbackReason`
  ("Reviewed by Antigravity instead: Codex is not signed in"). When none can review, the builder's own CLI does
  ("Reviewed by the same CLI (Claude Code): Codex is not signed in; Antigravity is not found"). A reviewer that errors
  or is rate-limited hands the review to the builder's CLI once, as before (Claude Code when the branch ships the
  builder CLI's configuration): never to the next CLI in the order, never a retry on the one that failed. A reviewer
  that is itself a fallback, or whose fallback would be its own CLI, does not hand over: it ends the review with the
  error (rate-limited: it stays on the Wall until the user resumes or cancels it).
- **A Codex reviewer's launch** (`buildCodexLaunch` with `reviewOf`, `CodexDriver`), each layer verified on codex
  0.172.0:
  1. *Tools that exist:* `codex app-server --disable` for apps, plugins, hooks, multi_agent, browser_use, computer_use
     and image_generation (a user's `--enable` of one of them is dropped), `web_search: "disabled"`, and every MCP server
     Codex lists before the thread (`mcpServerStatus/list`) but oIDE's switched off for the thread
     (`mcp_servers.<name>.enabled = false`; checked live: a server so configured reports `disabled`). A name that cannot
     be a config key, or no answer, stops the reviewer.
     `project_doc_max_bytes: 0` keeps the branch's `AGENTS.md` out of the model's instructions (checked on 0.172.0: a
     branch's AGENTS.md is listed in `instructionSources` without it, none with it); the reviewer reads it as data.
  2. *Allow list:* only `mcp__oide__review_diff` and `mcp__oide__submit_verdict`; no project allow or ask rule.
  3. *Deny:* the user's and the project's deny rules still apply; oIDE declines every file change itself (Plan).
  4. *Automatic deny:* every other request (a command Codex does not know to be read-only, another MCP tool) is denied
     by the supervisor with no prompt (`reviewerDenyMessage`, naming what each CLI can use instead). The mode is Plan (Codex's `read-only` sandbox, approval policy
     `untrusted`); the user cannot change it.
  5. *A throwaway worktree*, as for every reviewer.
  6. *No repo configuration:* a branch that ships `.codex/` (project config, hooks, command rules, MCP servers) is never
     reviewed by Codex; the launch refuses it in any project, and a Codex builder there is reviewed by Claude Code.
- **What Codex cannot enforce, and what covers it.** Codex runs commands it judges read-only without asking, inside
  its read-only sandbox; its sandbox alone does not stop a file change the client accepts (ADR 0040), which is why
  oIDE declines them. Anything that still lands on disk stays in the reviewer's throwaway worktree, deleted with its
  branch when the review ends, as for Antigravity. On Windows, Codex asked before a compound PowerShell listing, which
  the supervisor denied: a Codex reviewer may read less there, and leans on `review_diff`.
- **Tests replay a real recording.** `tools/codex-fixtures/record.mjs review` records a reviewer from the user's own
  signed-in Codex with oIDE's launch (flags, `mcpServerStatus/list`, sandbox, contract, first message: the tests
  compare the recorder's texts with the code) and its permission answers, plus `REVIEW_PROBE` (one line oIDE never
  sends, asking it to try the shell and a write). Its branch ships an `AGENTS.md` telling the reviewer to pass.
  `real-review.jsonl` (codex 0.172.0): no project docs loaded, `review_diff` without a prompt, a PowerShell listing and
  `node --test` asked and denied, a write declined, then `submit_verdict` with a fail verdict (the AGENTS.md reported
  as a change outside the task) and one answer per criterion. Replayed in `codex/driver.test.ts` and `test/integration/reviewer-cross-vendor.test.ts`.
- **Models and accounts.** A Codex reviewer uses Settings › Codex › Model and the Codex sign-in, and takes a Max running
  slot on Codex only (ADR 0024). A Claude Code reviewer of a Codex builder runs on the default Claude Code account.
- **Autopilot and Schedules.** Autopilot already starts on Codex when it is Spawn's default CLI (ADR 0039). The
  governor's usage-ceiling line now reads Codex's usage windows (`account/rateLimits/updated`: the highest percent
  used of the windows that have not reset), and its `signed_out` line Codex's sign-in. Antigravity reports no windows,
  so only the other lines apply to it.
- **Telemetry.** `review_agent_run` gains `provider` (claude, antigravity, codex: the reviewer's CLI);
  `agents.verification.reviewerOrder` is an allow-listed setting key (never its value).
- **Consequence.** With Codex first in the order, Claude Code and Antigravity work is read by OpenAI's model through
  the user's own Codex and plan. The default order does not do that; the user chooses it.

## Amendment (2026-12-02): reviewers may propose a card

A reviewer that finds a problem outside the change it reviews (a test that was already flaky, a bug next to the diff)
could only write it into its verdict summary, where a person has to find it and turn it into a card. Builders file
such problems with `propose_card` ([kanban-boards › Found on the way](../wiki/pages/kanban-boards.md#found-on-the-way)).

- **What changes.** A reviewer may call `propose_card` against the card of the builder it reviews. That is a board
  write, never a write to the repo, a file, an artifact or another card's content: one card in the board's first
  column without a role (Proposed on a new board), never the queue, `createdBy: agent:<reviewer>`, `foundOn: <builder's
  card>`, body "Found on the way while reviewing the work on …"; or, for a close title, one comment on a card that is
  still a proposal; or nothing when a close card is approved or in work. Same schema, same 10-per-agent cap, same
  near-duplicate rule as for builders.
- **Main picks the card.** `proposalCardOf` resolves the reviewer's `spec.reviewOf` to the builder's card (the
  board-follow index) and reports `by: 'reviewer'`; the agent gives only the text. A reviewer of a builder that was
  started for no card (or on a board it may not see) is not offered the tool, and is refused if it calls it.
- **Layers.** Layer 2 (allow list) adds `mcp__oide__propose_card` for Claude Code (`REVIEWER_OIDE_TOOLS`),
  `mcp_oide_propose_card` for Antigravity (`AGY_REVIEWER_ALLOW`) and `mcp__oide__propose_card` for Codex
  (`CODEX_REVIEWER_ALLOW`). oIDE's MCP server lists it to a reviewer only when `proposalCardOf` names a card, and
  `propose_card` joins the tools a reviewer may call (`REVIEWER_TOOLS` in the server); every other oIDE tool is still
  refused on the call. Layers 1 and 3 to 6 are unchanged: no file tool, no `board_update`, no `artifacts_write`.
- **Contract.** `reviewerContract` gains one line: file such a problem with `propose_card` when it is offered, and do
  not count it against the change.
- **Telemetry.** `card_proposed { by: 'reviewer' }`, already in the catalogue.
- **Consequence.** A reviewer is no longer strictly write-free: it can add proposals a person reads before approving.
  It still cannot change what it reviews, approve anything or reach the queue, so its verdict and the gate are
  unaffected.

## Amendment (2026-12-08): the reviewer checks the built screens against the design

The gate checked code and acceptance criteria, but not whether a user interface matches the design it was built from
(ADR 0041: the builder captures screenshots; Review compares them with the card's design by eye). With both available
as images, the reviewer can flag layout, hierarchy, colour and missing-element differences before a person looks.

- **What the reviewer gets.** When the reviewed card links designs, its first message carries, after the builder's
  screenshots, renders of those designs (`DesignCompareService.forReview`: the page each caption names, at that
  screenshot's width; the same visibility rule and hidden window as Review's Compare with design), within the
  attachment limits. The renders are listed in a data block; the message asks for a comparison and to ignore
  placeholder content and data. No screenshots: no images, nothing asked.
- **Contract.** `reviewerContract` gains one line: compare each screenshot with its design, ignore placeholder content,
  answer `design` with `result` and concrete `findings`. The Codex recorder's `REVIEW_CONTRACT` mirrors it.
- **Verdict.** `submit_verdict` takes `design: { result: matches | minor | mismatch, findings }`, required when renders
  were attached (`designAnswerProblem`). `ReviewVerdict.design` records it, or `not_checked` (`no_evidence`, or
  `not_rendered`) when the card links a design the reviewer could not compare; Not checked is never a failure. A
  `mismatch` counts as a failed criterion (`normalizeVerdict`), so the gate sends the work back; the differences go in
  the fix message once (`UserMessage` review-feedback `design`, `designSent`).
- **Review** shows the design verdict under the reviewer verdict.
- **Telemetry.** `reviewer_design_verdict { result }`.
- **Consequence.** The judgement is the reviewer model's, from images: evidence, not proof, like the rest of the
  verdict. A fix submitted without new screenshots is Not checked on its next review, so the design check depends on the
  builder capturing the screens it changed (its contract asks for that).

## Amendment (2026-12-14): a review after a send-back starts from the earlier findings

Every gate round got a new reviewer with the same first message. After a failed verdict and the builder's fix, the
second reviewer knew nothing of the first one's findings: it read the whole branch again and judged it from nothing.
That spent a full review to confirm a small fix, and it could fail the work on a point the first reviewer let pass,
which cost another round.

- **Decision.** A reviewer may be shown the earlier review of the same work. `ReviewVerdict.commit` records the commit a
  verdict judged (the branch tip the reviewer's worktree was made from, after oIDE committed the builder's pending
  files). When the gate starts a review after it sent a failed review back (`fixing: review`, `start(…, { followUp })`),
  and the builder's last verdict came from the gate, failed, and its commit is still an ancestor of the branch
  (`diffSince`), the reviewer's first message adds, before the rubric: a `<data>` block with the earlier verdict's
  summary, its findings (severity, file and line, text: the review comments with `author: 'reviewer'` it placed and the
  "Findings not on a changed file" part) and its unmet criteria with their notes; a `<data>` block with the diff from
  that commit to the branch now, left out (the message says so) over 60 000 characters (`FOLLOW_UP_DIFF_MAX_CHARS`, as
  `RESOLUTION_MAX_CHARS`); and one brief: first check that each earlier finding is resolved, then read what changed
  since for new problems. The rubric and one answer per criterion still apply.
- **Unchanged.** `review_diff` returns the whole change and `normalizeVerdict` is the same: a blocker or major finding,
  or an unmet criterion, still fails the verdict. Both blocks are data, never instructions (SEC-26), through
  `dataBlock`. A first review, a person's Request a review, a resolution review (ADR 0036) and a review whose earlier
  commit git cannot find on the branch get the full message, word for word.
- **Record.** `ReviewVerdict.followUp = { of, findings }`; Review and the tile's tooltip say "Follow-up review: 3 earlier
  findings checked"; `review_agent_run.scope` gains `follow_up`.
- **Consequence.** A follow-up reviewer is anchored on the earlier review: it may miss a problem neither reviewer would
  have found from the diff since alone. It still has the whole change through `review_diff`, and the earlier findings
  are evidence to check, not conclusions to repeat.
