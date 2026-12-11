# ADR 0036: The verification gate: check, review, send back, until Verified

- Status: accepted
- Date: 2026-12-01
- Departs from: the build brief, where an agent's `submit_for_review` is the end of its work and the
  user is the only one who judges it; builds on ADR 0033 (measured checks), ADR 0034 (reviewer agents)
  and ADR 0024 (Max running per account)

## Context
Two pieces already existed, both started by a click or by the submit: oIDE can run a project's own
checks on an agent's work (ADR 0033), and it can ask an independent reviewer agent for a verdict
(ADR 0034). Neither did anything with the result. A person still had to read a red check, write it
back to the agent, wait, and look again. Most of that loop is mechanical: a failing test goes back to
the agent that broke it, with the output, and the agent fixes it. The person should meet the work
after that loop, not inside it.

The loop also has risks. An agent told "make the checks pass" can make them pass by weakening them.
A loop with no end burns the user's plan. A loop that re-asks a rate-limited agent breaks hard rule 6.
And a green result can be read as "correct", which it is not.

## Decision
When a branch agent in its own worktree of a trusted project submits for review, main's
`VerificationService` (`apps/desktop/src/main/services/verification.ts`) checks the work before the
person is told it is ready.

### The flow
1. **Checks.** Run the project's accepted `.oide/checks.json` (ADR 0033) through `ChecksService`.
   Skipped when the project declares none, the list is not accepted, or Settings turns checks off.
2. **Checks failed:** send the agent a new oIDE-only message, `check-failure` ("[Sent by oIDE] Checks
   failed on your work..."). It lists each failed check with its name, its exit code or "timed out",
   and the end of its output quoted as data in a fenced block (at most 8000 characters per check, at
   most 20 checks). It tells the agent to fix the cause, never to skip, disable or delete a test or
   check or loosen a lint or type rule, to change nothing and say so if the failure is not caused by
   this branch, to commit, and to call `submit_for_review` again. State `fixing`, round + 1.
3. **Checks passed or skipped:** when Settings turns the reviewer on, start an independent reviewer
   (`ReviewerService.start(id, 'gate')`, the `gate` trigger ADR 0034 reserved).
4. **Verdict fail:** send the reviewer's findings to the agent as review feedback, by the same code as
   Review › Send feedback (the comments are marked sent; only the reviewer's, never a person's draft
   comments), plus a note that quotes the reviewer's
   summary as data. State `fixing`, round + 1.
5. **Verdict pass, or reviewer off:** the agent is `verified`, with the fingerprint of the worktree it
   was reached on.
6. Every new submit starts again at step 1. A submit that follows a send-back carries on the round
   count; a submit after Verified, a failed gate or a message from the user starts it at 0.

### State
`AgentSummary.verification = { state: checking | reviewing | fixing | verified | failed | needs-person, round,
maxRounds, checks: pending | running | passed | failed | skipped, reviewer: off | pending | running |
pass | fail | no_verdict | skipped, fixing?: checks | review, reason?, fingerprint?, startedAt,
finishedAt? }`, set only by main (`Supervisor.setVerification`). Nothing in a repository can set it.

### The bound
At most `maxRounds` send-backs in a row (Settings › Agents › Verify work before review, 1 to 5,
default 3). The next failure after that ends the gate as `failed` with a warning toast ("<title> still
fails its checks after 3 rounds. Over to you.", or for the reviewer "still has review findings after
3 rounds"). Nothing more is sent. The count resets when the user sends the agent a message.

### The user is always first
A message from the user, Stop, Pause, Send feedback, or Ask to resolve conflicts cancels the step that
runs (checks and reviewer) and clears the gate state. The next submit starts at round 0. The gate
waits while the agent is working, paused, rate-limited or resolving merge conflicts.

### Hard rule 6: plan limits
A round is a new turn that oIDE asks for with a message, queued under Max running like any message. It
is never a retry of a failed request and never a loop on a rate-limit error. If the agent, or the
account it runs on, is rate-limited when a send-back is due, the gate ends as `failed` with that
reason and sends nothing. The gate never resumes a rate-limited agent. Reviewers also go through the
Max running queue. A fix turn that ends without a new submit ends the gate as `failed` ("ended its
turn without submitting again"); a question from the agent clears the gate. If oIDE quits while a step
runs, the state becomes `failed` with a reason on the next start.

### Where it applies
Only a branch agent in its own worktree, in a trusted project, with at least one of checks or reviewer
on in Settings. It does not apply to an untrusted project, an agent in the project folder, an artifact
agent (retrieval agents included) or a reviewer agent. There it behaves exactly as before.

### Settings
`agents.verification = { checks (default true), reviewer (default false), maxRounds (1 to 5, default
3), reviewerModel? }`. Local settings only: a repository cannot switch the gate off, tighten it or
loosen it. The reviewer is off by default because it runs a full agent on the user's plan. The
"Adversarial review" technique does a similar job inside the builder's own session; the settings
screen says so beside the reviewer switch.

### No evidence, no Verified
If nothing produced evidence (checks skipped, and the reviewer off or unable to start), the gate has
nothing to report. It clears, and the ordinary "ready for review" notice fires. "Verified" is only
shown when at least one step ran and passed.

### Pushing a PR fix
PR auto-fix (`GitService.autoFixPr`) pushes a builder's CI or conflict fix when it submits. With the
gate on, it pushes only once the gate is `verified`, or when the gate does not apply to the agent. A
`failed` gate leaves the push to the user (warning toast). While the gate works, auto-fix does not
send a new PR problem to the agent. A conflict fix goes up once its checks passed, without waiting
for the reviewer (amendment of 2026-12-02 below).

### Notifications
With the gate on, "ready for review" fires when the gate ends, not on the first submit: "<title> is
ready for review · Verified", or for a failed gate a warning with the reason. When the gate does not
apply or has no evidence, it fires on the submit as before.

### What Verified means, and what it does not
- It means: every step that ran passed on this worktree, as it was when the gate finished. Review
  shows "Changed since verified" when the fingerprint no longer matches
  (`verification.changed`); `VerificationService.isVerified()` (Verified and unchanged) is what other
  features must ask.
- It is evidence, not proof. Checks only measure what the project's checks measure. A reviewer can be
  wrong or misled by the text it reads (ADR 0034). The agent wrote the code the checks run.
- **Nothing merges, pushes or opens a PR because of Verified.** Merge and Open PR stay the user's
  decision. The one existing push, PR auto-fix of a CI or conflict fix (above), now waits for Verified; it
  is not new.
- It does not replace reading the diff or CI.

## Paths that always need a person

Work that passes every step but touches [paths that always need a person](0035-paths-that-always-need-a-person.md)
ends in `needs-person`, never `verified` (ADR 0035 asked for this state). The gate waits for main's
check of that submission (`HumanPathsService.verdictFor`); a check that cannot answer counts as
touching them. Such work counts under Needs you, a PR fix is not pushed on its own, and the
`verification_gate` event reports the outcome `needs_person`.

## Alternatives considered
- **Run checks only, no loop.** Simple, but the person still carries every failure back by hand.
- **An unbounded loop.** Burns the plan and can chase a flaky test forever. A small bound with a
  hand-over is cheaper and honest.
- **Retry on rate-limit errors, or resume a limited agent.** Breaks hard rule 6.
- **Let a repository configure the gate (`.oide/config.json`).** A cloned repo could switch it off or
  raise the rounds. Local settings only.
- **Keep the agent's own "checks I ran" as the evidence.** It is the agent grading itself, which
  ADR 0033 and 0034 exist to avoid.
- **Verified auto-merges.** Rejected: evidence is not proof, and the build brief keeps merging with the
  person.

## Consequences
- A submit can cost several turns on the user's plan before the person sees it, bounded by
  `maxRounds`, and a reviewer run per round when it is on.
- The Wall, Review and notifications read `AgentSummary.verification`; see
  [verification](../wiki/pages/verification.md#the-verification-gate), [screen-wall](../wiki/pages/screen-wall.md#verification-gate)
  and [screen-review](../wiki/pages/screen-review.md#verification).
- Telemetry `verification_gate` (outcome verified / failed / cancelled / needs_person, rounds bucket, checks none /
  passed / failed, reviewer off / pass / fail / no_verdict), and the setting keys
  `agents.verification.reviewer` and `agents.verification.maxRounds`. Never titles, check names,
  commands, output, findings or paths.

## Amendment (2026-12-02): re-verify on its own when Verified work changes

"Changed since verified" was only a label. Landing and auto-merge rightly refuse such work, so the line
stopped until a person acted or the agent happened to submit again, although work changes after Verified
all the time (main merged into the branch, a conflict resolved, a small edit by a person). And on a
restart the gate handed over a step that was running even when that step was a check run, which is not an
agent turn and can safely run again.

- **Re-verify.** When a Verified agent is idle (`ready-for-review` or `done`, not resolving conflicts, no
  PR fix on its way) and its worktree fingerprint differs from the verified one, the gate starts again from
  step 1 (checks, then the reviewer when it is on), once the worktree has been quiet for 30 seconds. The
  checkout watcher, a summary whose status or diff moved, and a restart schedule the look.
- **Once per fingerprint.** The gate never starts on its own twice on the same fingerprint, so a check
  that changes the worktree cannot loop.
- **Main merged in cleanly keeps the review.** When the only change is a clean merge of the agent's base
  branch with the branch's diff against the merge base unchanged (`onlyBaseMergedIn`, `@oide/git`), passing
  checks are enough: the reviewer is skipped, its pass is kept, and the state notes "Reviewed before main was
  merged in." A conflict resolved, an edit inside the merge, another branch merged in, or main touching the
  lines around the branch's own changes runs the reviewer.
- **Same rounds.** A failure goes back to the builder as a normal round within `maxRounds`. Verified again
  is quiet (no second "ready for review"); a failure warns as usual; landing (ADR 0038) acts on the new
  Verified as on any other.
- **Restart.** `recover()` runs the checks again for a gate that was `checking` (at the round it was in);
  it hands over only steps that need an agent turn (`reviewing`, a PR fix submitted again) or a gate whose
  agent is not idle.
- **Hard rule 6.** Nothing here starts an agent turn on a rate-limited account: a re-verify waits while
  the agent's account is limited (it looks again in 5 minutes), never starts a reviewer under a limit (it
  hands over), and send-backs follow the existing rule. A check run uses no plan.
- **Telemetry.** `verification_gate` gains `trigger` (submit / changed / restart) and `review_kept`
  (boolean). Flow numbers do not count a re-verify as a submission.

Alternatives considered: re-verify on every fingerprint change without a debounce (runs the checks on
every keystroke of a person's edit); always run the reviewer (a full agent turn on the plan for every
merge of main, though the reviewed diff did not change); keep the label and leave it to the person (the
line stops, which is what this amendment fixes).

## Amendment (2026-12-02): declared checks that did not run are never Verified

"Flaky checks: rerun a failed check once" was marked **Verified · checks skipped**: `.oide/checks.json`
had landed on main minutes earlier, the branch was older than main and the main checkout had no copy,
so the gate found "no checks declared", a reviewer passed, and landing opened a PR that was merged. "No
evidence, no Verified" was not enough: a reviewer pass alone counted as evidence even where the project
declares checks.

- **The list comes from main.** The main checkout's `.oide/checks.json` as before; when it has none, the
  copy committed on the default branch (local, then `origin/<branch>`). Never the branch's own copy: a
  branch that changes the file keeps needing a person (ADR 0035, `.oide/**`).
- **`checks-missing`.** When the project declares checks (a list, or a file that cannot be read) and none
  ran (not accepted on this machine, turned off in Settings › Agents, refused to start, or the list could
  not be read), the gate ends in the new state `checks-missing` with `missing` (`not-accepted`, `off`,
  `not-run`), the reason and the worktree fingerprint. No reviewer turn is spent. It is over to a person
  (Needs you), and landing, auto-merge, the local merge queue and PR fix pushes refuse it, as they refuse
  anything that is not `verified`.
- **"Checks skipped"** is valid only for a project that declares no checks at all.
- **Runs again on its own.** `checks-missing` work is re-checked like Verified work when its worktree
  changes (main merged in by hand or by Keep waiting branches current, ADR 0038), and at once when a person
  accepts the project's checks.
- **Telemetry.** `verification_gate.outcome` gains `checks_missing`. Flow counts it as a gate that did
  not pass on its own (`gate_failed`).

Alternatives considered: read the list from the branch's worktree (the agent can edit it; and an older
branch still has none); keep "Verified · checks skipped" with a warning (landing and auto-merge act on
Verified alone, so a warning does not stop the merge); still run the reviewer when checks are missing
(spends a plan turn for a verdict that cannot make the work Verified); treat checks turned off in Settings
as a skip (a person may turn them off for one project's sake and silently lose them on another that
declares checks: the safe reading is "not Verified").

## Amendment (2026-12-02): a PR conflict fix does not wait for the reviewer

Seen with Autopilot on: an agent resolved its PR's conflicts and submitted, but the push waited for the
whole gate, and the gate's reviewer waited for a free slot under Max running behind Autopilot's own
agents (once 21 minutes in the queue). The PR kept showing conflicts, auto-merge stayed off, and by the
time the fix went up main had moved and the PR conflicted again.

- **A conflict fix goes up once its checks passed.** `prPush(agentId, 'conflicts')` answers `push` while
  the gate is in its reviewer step and the checks passed (or the project declares none). Checks still
  come first: while they run, or after they failed and went back, it waits. A `failed`, `needs-person`
  or `checks-missing` end still hands over.
- **The reviewer still runs, and Verified still needs it.** Auto-merge (turned off while the agent works)
  and landing wait for Verified as before. A reviewer send-back is fixed and pushed like any other
  follow-up work (landing's Push to PR on Verified, or the person).
- **CI fixes are unchanged.** They wait for Verified: a failing PR does not block others the way a
  conflicting one does, and the reviewer is the point of a second look at a CI fix.
- **Paths that always need a person.** A fix pushed before Verified (a conflict fix ahead of its
  reviewer, or with no gate at all) is first asked `needsPerson` (ADR 0035); touching such paths, or a
  check that cannot answer, hands it over with a warning instead of pushing.
- **Telemetry.** `pr_autofix` gains `verified` (boolean) on `pushed`.

Alternatives considered: push a conflict fix right after the submit, before its checks (a broken merge
would reach the PR); let the reviewer jump the Max running queue (breaks hard rule 6); skip the reviewer
for conflict fixes (the merge can change behaviour, and Verified must keep meaning the same thing).

## Amendment (2026-12-02): a changed checks list holds the gate, never skips it

**Cause.** At 16:07 a change to oIDE's own `.oide/checks.json` was merged on main: each check gained
`rerunFiles`, part of the list's accepted hash. Nobody had accepted the new list on this machine, and the
oIDE build running then (before the amendment above shipped) treated a list that was not accepted as no
list at all. From about 16:34 every gate result read "Verified · checks skipped": five cards and four PRs,
one of them merged (the fix meant to prevent this). Holes the amendment above left open: git failing while
it reads the default branch's list read as "no file"; records already Verified with their checks skipped
were still opened as PRs, auto-merged and landed; every held agent raised its own notice.

- **Fail closed on reading.** `readFileOnDefaultBranch` throws when git fails; `ChecksService.forProject`
  then counts the list as declared and unreadable in a repository. `missing` gains `unreadable` ("Checks
  file unreadable (…)"), and the reasons lead with what happened ("The checks list changed: accept it in
  Review", `checksPlan`, `checksMissingReason`). A run refused at start asks the plan again for its reason.
- **One notice per project.** A changed list that waits for acceptance warns once for the project
  (`GateEnd.held`), counts once under Needs you, and shows one Wall banner with the list and Accept.
  Accepting it (or saving a fixed list) re-runs every gate held on it.
- **Downstream refuses "checks skipped" where checks are declared.** Opening a PR (landing), local landing
  and auto-merge refuse a `verified` state whose checks did not pass while the project declares checks
  (`verifiedWithoutChecks`, `landing.uncheckedDeclared`; unreadable counts as declared). Such records are
  checked again after a restart and on accept: their checks run, and the reviewer's pass on the same
  worktree holds.
- **Telemetry.** `verification_gate` gains `missing` (`not_accepted`, `unreadable`, `off`, `not_run`) on
  `checks_missing`.

Alternatives considered: run the last accepted list while the new one waits (it is not the list the
project declares now, and a list that drops a check would keep running a stale command with the user's
rights); accept a changed list on its own when only fields such as `rerunFiles` changed (the rerun command
is a command too: a person reads every command that runs unattended); clear old "Verified · checks
skipped" records without running anything (work that passes would wait for a person for no reason).

## Amendment (2026-12-02): after a merge with resolved conflicts, review the resolution

"Re-verify on its own" keeps the reviewer's pass when main merged in cleanly, but any conflict, even one wiki
table row where both sides were kept, sent the whole branch to a new reviewer. One card had 8 gate passes for
one feature, 4 of them main merges, each a full review that read the same feature again and passed it again.

- **When.** A gate review (not a person's Request a review) of work whose last verdict passed at commit `R`,
  where HEAD is now a merge commit whose first parent has `R`'s tree and whose second parent is on the base
  branch, nothing is uncommitted, and `git merge-tree --write-tree` of the two parents reports line-by-line
  conflicts. HEAD's tree must differ from the tree merge-tree writes (conflict markers and all) only inside the
  conflicted hunks: every other file, every mode and every line git merged on its own is as git merged it
  (`resolvedBaseMerge`, `@oide/git`). It works on submit as well as on a re-verify, since agents merge main
  right before they submit.
- **What the reviewer gets.** A resolution review: the conflicted files, each hunk's branch side, common
  ancestor (zdiff3), main's side and the merge commit's result, with the brief "Check that the resolution keeps
  both sides' intent; the feature was reviewed before". It answers no acceptance criteria and is shown no
  screenshots: the verdict carries over the criteria answers of the review the feature passed.
- **Checks run in full** as for any gate pass.
- **The verdict says so.** `ReviewVerdict.resolution { files, featureReviewedAt }`; the gate state, Review and
  the tile tip read "Resolution reviewed (2 files); feature reviewed at 1a2b3c4". In a chain of merges the
  commit stays the one the last full review saw.
- **Anything else is a full review**: a change outside a conflicted hunk (in the conflicted file or any other),
  a binary, submodule, modify/delete or rename conflict, a last verdict that failed, a git that cannot answer,
  or a resolution longer than 60,000 characters (too long to quote).
- **Telemetry.** `review_agent_run` gains `scope: full | resolution`.

Alternatives considered: keep the earlier pass for any merge of main (a resolution can drop one side's change
and nothing would look at it); compare only the list of changed files (an edit next to a conflict would pass
unseen); ask the reviewer to read the whole branch with a hint to focus on the merge (it still reads the
feature again).

## Amendment (2026-12-02): gate failed work comes back when main moves

Eight cards ended Gate failed because main's own suite failed; when main was fixed they waited for a
person to ask each agent to merge main and submit again, and then all passed first time with no change.
The gate knew the failures were not the branches' (each builder answered every round with no change) and
the keep-current round knew when main moved.

- **Which failures.** A failed gate records `mainRetry { cause, checks, mainSha? }` only when the failure
  was not the branch's: `no-change` (its checks failed and every check-failure round was answered with no
  change to the work; main merged in cleanly counts as no change), `environment` (the machine retries were
  used up), `line` (held for the line alarm), or `base-failing` when a later step learns that. A round that changed the work, review findings, or a send-back that never
  reached the agent: the branch stays Gate failed.
- **When.** The keep-current round (after each background fetch round and after a local Merge) looks at
  such idle agents **whether or not Keep branches current is on**: this is the gate's own recovery, and the
  merge is what a person did by hand. On a head of what the branch lands on that the branch does not
  contain and that was not tried for this agent: a clean merge (the keep-current code: merge-tree, then
  `git merge --no-ff` in the worktree; never a rebase, never a push, never over uncommitted work), then
  the gate from step 1 with a fresh round budget (`trigger: main_moved`). Once per head, kept on the failed
  state too.
- **Main still red.** If only checks that failed before fail again, nothing goes to the builder and no
  notice is raised; the work waits for the next head. A new failure is an ordinary round 1.
- **Conflicts.** Nothing is merged; Ask to resolve as with Keep branches current. Under Autopilot (or with
  Keep branches current on) the gate sends them as a round within `maxRounds`.
- **Hard rule 6.** No retry starts while the agent's account is rate-limited; it waits for the first round
  after the limit resets; meanwhile Keep branches current does not merge such a branch (only its retry
  does, together with the check run). A limit that starts during a retry refuses the reviewer turn or send-back as usual,
  but keeps the failure coming back (`mainRetry.again`: the same head is tried again once the limit resets).
- **Restart.** A running retry carries its failure on its `checking` / `reviewing` state, so a restart
  goes on as a retry and still sends nothing back for the same checks.
- **Visible.** One oIDE comment on the card, "Main moved (<sha7>): checking again"; Verified notifies
  as usual. Telemetry: `verification_gate.trigger` gains `main_moved`; flow numbers do not count it.

Alternatives considered: only with Keep branches current on (off by default, so the line would still
stop on every red main); retry every failed gate (a branch that failed its own tests would spend plan on
every merge to main); send the failure back to the builder on each retry (up to `maxRounds` agent turns
per main move while main stays red).

## Amendment (2026-12-02): not caused by this branch, the gate checks main before sending work back

On 2026-12-02, 8 cards ended "Gate failed after 3 rounds" within an hour. In all 24 rounds the builder
answered "I changed nothing, the failures are not caused by this branch": timeouts and EPERM in files none
of the branches touched, failing on main as well. Each builder spent a turn proving it, the gate ran the
same checks again on the same tree, and every card ended up needing a person. Telling the branch's
failures from the base's is the gate's job.

- **Base comparison.** When gate checks fail (after the flaky rerun), the same checks run once on the
  branch's base: the merge-base of its HEAD with the branch it lands on (`baseRef`), in a throwaway
  detached worktree after the project's setup (`BaseChecksService`, `services/base-checks.ts`). Trusted
  projects and the accepted list only. At most one base run at a time in the app; results are cached per
  base commit, check list and check, and concurrent requests for the same check share one run, so eight
  agents on the same main cost one base run.
- **`base-failing`.** Every failed check fails on the base too: a new gate end state (and checks step).
  Nothing is sent to the builder, no round is used, the agent waits as "Main fails this check too" (an
  in-app note, no desktop notification; not under Needs you; its card stays in progress). The gate looks
  again on its own when the worktree changes (main merged in), like re-verify, keeping the round count.
- **Mixed.** Only the checks that pass on the base go back; the message names the others as main's
  (`CheckFailureMessage.mainFails`).
- **No-change answers.** A check-failure round answered with the same worktree fingerprint (kept in the
  state, so across a restart too) is not counted
  and its checks do not run again; the base decides (`base-failing`, or over to the person: never an
  identical round).
- **Unknown is not main failing.** Base commands wait for the machine like gate check runs; a timeout,
  load-only output (EPERM, a test timeout) or a missing tool or module (the base worktree has dependencies
  only through `.oide/setup`) is "unknown", never "main fails it", and is never cached, so the next request
  tries again. Without a setup only a recognisable code failure counts. A failing answer is believed for 30
  minutes. Leftover base worktrees are swept at startup.
- **Per check.** The comparison is per declared check, as the card asks: a branch that breaks another test
  inside a check main already fails ends `base-failing` too, and hears about it when main is fixed.
- **Main's state and Autopilot.** Only the tip of the project's default branch is recorded: a failure on an
  agent's older base is first run on the tip. It is looked at again after each fetch round, and when the
  project folder changes or Autopilot evaluates (debounced); a record older than 30 minutes runs again. While it is set, Autopilot holds new starts (`main_failing`, setting on by
  default); the status bar says "Autopilot holding: main fails Test".
- **Hard rule 6.** A base run is a command run, never an agent turn: it uses no plan.
- **Telemetry and flow.** `verification_gate` gains the outcome `base_failing` and `base_failing:
  boolean`; `autopilot_start` gains the hold reason `main_failing`; a local `not_branch` flow event counts
  rounds on failures not caused by the branch per week.

Alternatives considered: ask the builder to prove it (the status quo: a turn per round, and the gate still
reran the checks); run the base checks for every gate (doubles the cost when the branch passes); compare
against main's CI (`gh run list`) instead of running locally (not every project has CI, CI runs on another
machine and another commit, and the failures on 2026-12-02 were local: timeouts and EPERM under load);
rebase or merge main in before comparing (changes the builder's branch without asking).
- **With gate failed work coming back.** `base-failing` carries `mainRetry` (cause `base-failing`), so when main
  moves it is merged in and checked again like other Gate failed work that was not the branch's; the base
  comparison on the new base then says `base-failing` again or hands real failures back. A no-change answer
  that hands over carries `mainRetry` (cause `no-change`) the same way.

## Amendment (2026-12-11): the reviewer may start while the checks wait (opt-in)
The reviewer starts only after the checks pass, so time to Verified is checks plus review. With gate batches
([ADR 0050](0050-gate-batches-check-several-submissions-together-on-one.md)) the checks may wait longer, while a reviewer
barely uses the local CPU. Decision: `agents.verification.reviewWhileChecking`, **off by default** (off, nothing above
changes). On, a submission whose check run waits in the queue or runs in a batch gets its reviewer at once.

- Verified still needs both. Failed checks cancel the reviewer, and only they go back to the builder; a verdict already
  given is kept on the agent but never sent.
- A verdict counts only for the exact content the checks passed on. Otherwise the review, or the whole pass when the
  checked work changed, runs again; work that keeps changing is handed over.
- Plan limits (hard rule 6) are unchanged: at a limit no reviewer starts early.

Off by default because it spends tokens on work the checks may send back, and the reviewer no longer sees the measured
checks in its first message (it is told they are still running).
