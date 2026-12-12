# ADR 0050: Gate batches: check several submissions together on one stacked tree

- Status: accepted
- Date: 2026-12-11
- Departs from: ADR 0036 (the verification gate runs the project's checks once per submitted agent, in that agent's
  worktree); builds on ADR 0033 (measured checks), ADR 0035 (paths that always need a person) and the Batches amendment
  of ADR 0038 (local landing checks several Verified changes together on one stacked tree)

## Context
The gate runs the project's full checks once per submission, in the agent's own worktree, at most 2 runs at a time
(1 while agents are busy). With many agents submitting, runs queue for hours and load the CPU so heavily that runs fail
from load rather than from the code. Local landing already checks several Verified changes together on one stacked tree
(ADR 0038 amendment 2026-12-11, `LandingChecksService`, `GitService.stackForBatch`); one run then answers for N changes
when they work together. The gate can do the same before Verified, but then "checks passed" must mean something
precise, some submissions must stay out, and a failure must reach only the agent that caused it.

This ADR settles those meanings, the setting, and the algorithm that sizes a batch (`planGateBatch`, a pure function in
`apps/desktop/src/main/services/gate-batch-plan.ts`). Running batches (the stacked tree in an oIDE-owned worktree) and
pinning a failure on one member (bisection) are later cards that wire it in.

## Decision

### What a gate batch checks
- A gate batch stacks its members' **pinned commits** onto what they land on: the landing target
  (`GitService.landingTarget`) when the project merges into main, otherwise the tip of each branch's base. All members
  share that base; members with different bases are never in one batch. The chain is built as local landing builds it
  (`git merge-tree --write-tree` and `git commit-tree`, no checkout, no ref moved), and the checks run once, on its last
  commit, in a worktree of oIDE's own. The rules of every gate run still apply: trusted projects, the accepted list,
  the machine's capacity, and load symptoms or a missing dependency are no answer rather than a pass.
- **Only members with the same accepted list hash and the same base** go together: a batch runs one list on one tree.

### What "checks passed" means for a member
For each member, the project's checks passed **on a tree that holds its pinned commit, main (or its base) and the other
members**. Not on its branch alone. The reviewer step and everything after the checks in ADR 0036 are unchanged and stay
per member. Verified still says the same thing it said: the checks passed with this work merged onto what it lands on,
which is what the gate's merge of main before the checks already meant. Landing still checks the final tree
(ADR 0038): a gate batch never replaces the landing check, so nothing reaches main on the strength of a tree that held
other work which then did not land.

### How failures are attributed
A failed or unanswered batch sends **nothing to any builder** at first. A failure is sent to a member only once it is
pinned on that member alone: by a run of the batch's members in smaller groups down to one (the bisection card), or by
the member's own run alone. Until then each member stays in `checking`. A failure that appears only when two members
meet shows on the second of them to run with the first, as a landing batch's does.

### Never batched
These run alone, in their own worktree, as before this ADR:
- **Fixers of a failing main** (`fixesMain`, ADR 0039 amendment 2026-12-07). They also go first.
- **Diffs that touch paths that always need a person, or that the package.json rule flags** (ADR 0035 and its amendment
  of 2026-12-02). Such a diff can change what the checks run or how they judge (a script, a config, a test helper), so
  it could weaken the checks for the other members.
- **Members that conflict when stacked**: one that conflicts is left out of the chain and goes alone, where its
  conflicts reach the agent as before.

### The setting
`agents.verification.gateBatch[projectId]` (`gateBatchOf`): `auto` (every project not listed) or a whole number from 1 to
10. `auto` is a cap of `GATE_BATCH_AUTO_CAP` = 6; a number is the cap; 1 turns batching off. Local settings only, never
read from the repository or a board: it changes how the checks run, not what may land, so it needs no confirmation.
`gateBatchCap` turns it into the planner's cap.

### Batch size
Under the cap, the size follows the recent failure rate. A failed batch costs extra runs to find the culprit, so a
higher rate gives smaller batches.

The planner reads the project's **last 20 check outcomes** (batches and runs alone alike, each with its size) and
estimates the chance p that **one member** fails: with f the share that failed and s their mean size,
p = 1 - (1 - f)^(1/s). Reading p rather than the batch failure rate keeps the size from oscillating (a smaller batch
fails less often for the same work), and counting runs alone lets a project that dropped to 1 climb back. With fewer than
3 outcomes, the cap applies. Only random samples count: a failed batch is one outcome, and the groups and runs alone its
hunt checks afterwards are not (they were picked because they hold the failure; amended 2026-12-12).

Cost model: a batch of k costs one run; when it fails (probability 1 - (1 - p)^k) every member runs again alone, k more.
That is the cost without bisection, an upper bound the bisection card can only lower. Expected runs per member:
E(k) = 1/k + 1 - (1 - p)^k; one at a time costs 1.

| p (per member) | E(1) | E(2) | E(3) | E(4) | E(6) | best k |
| --- | --- | --- | --- | --- | --- | --- |
| 1 % | 1.00 | 0.52 | 0.36 | 0.29 | 0.23 | 10 |
| 3 % | 1.00 | 0.56 | 0.42 | 0.36 | 0.33 | 6 |
| 5 % | 1.00 | 0.60 | 0.48 | 0.44 | 0.43 | 5 |
| 10 % | 1.00 | 0.69 | 0.60 | 0.59 | 0.64 | 4 |
| 15 % | 1.00 | 0.78 | 0.72 | 0.73 | 0.79 | 3 |
| 20 % | 1.00 | 0.86 | 0.82 | 0.84 | 0.90 | 3 |
| 30 % | 1.00 | 1.01 | 0.99 | 1.01 | 1.05 | 3 (≈ 1) |

The sizes (`SIZE_BY_FAILURE`):
- **p under 3 %: the cap** (6 by default). 6 is the best size at 3 % and within 0.04 runs of the best below it; the cap
  keeps one batch's run, and a failure's blast radius, bounded.
- **3 % to 10 %: 4.** The best size from 7 % to 12 %, and within 0.03 of the best between 3 % and 7 % (0.01 from 5 %);
  it costs 0.36 to 0.59 runs per member instead of 1.
- **10 % to 20 %: 3.** The best size from 12 % on; within 0.01 of the best at 10 %.
- **20 % and over: 1, no batches.** Half the batches fail (1 - 0.8^3), every member of a failed batch waits a second
  run, and the saving is under a fifth of a run per member, falling to nothing at 30 %.

In batch failure rates, as a person sees them: batches of 6 shrink once about 17 % of them fail, batches of 4 once about
34 % do, batches of 3 stop once about half do.

### Holding a free slot
With fewer runs of the oldest member's list hash waiting than the size, a free slot may be **held for more members only
while builders of the project work on a turn or Autopilot cards are eligible to start** (both turn into submissions
soon). The hold ends at the oldest member's submission plus min(typical full run / 4, 3 min) (`checks:typical:<projectId>`;
3 min when unknown), so it never holds once the oldest has waited that long, and adds at most a quarter of a run to
anyone's wait. Then the group runs as it is: two or more together, one alone. **One waiting run with nothing coming
starts alone at once.**

### The planner
`planGateBatch(input)` returns `{ take: agentIds }` (two or more, oldest first), `{ waitUntil }`, `{ alone: agentId }`
or `{ idle: true }` (nothing waits, or no slot is free). Its inputs are all parameters: the waiting runs (agent id, list
hash, submitted at, why never batched), the builders working, the eligible cards, the free slots, the typical run, the
recent outcomes, the cap and the time. It does no I/O: no fs, git, timers or clock.

## Alternatives considered
- **Batch by the batch failure rate directly** (under 10 % the cap, under 25 % 4, under 50 % 2). Simpler, but the rate
  it reads depends on the size it chose, so the size swings between two values for the same work, and at size 1 it has
  no new outcomes to recover from.
- **Send a batch's failure to every member.** Fast, but it tells builders to fix what others broke; ADR 0036 sends a
  failure only to the work that caused it.
- **Batch fixers and person-gated work too.** A fixer must not wait on others while main is red, and a diff that can
  change what the checks do must not judge others' work.
- **Always wait to fill the batch.** It saves runs on a quiet project at the cost of latency nobody asked for; the hold
  only applies when more submissions are known to be coming.

## Consequences
- With k members that work together, one run answers for k submissions; with a 5 % member failure rate, batches of 4
  cost about 0.44 runs per member before bisection.
- A member's Verified rests on a tree with other members in it; landing's final check covers the case where they do not
  all land.
- The gate keeps one more worktree per project with batches on (the later card); 1 in the setting keeps today's gate.
- Telemetry: none in this card (the planner is not wired in). The card that runs batches adds a bucketed
  `gate_batch { outcome, size, check_ms }`, like `local_landing_batch`, and `agents.verification.gateBatch` to the
  allow-listed setting keys once Settings can change it.

## Amendment 2026-12-11: the whole computer feeds the planner, and slots take turns
Check slots, the CPU and Max running are shared by every project, so the planner and the slot order look at all of them.

- **Coming submissions** are the project's builders on a turn plus its Autopilot cards, on any board, that may start
  soon, counted only up to the **agent slots** left for them: a new planner input, Max running less the agents running and less
  the cards of other projects about to start. Cards elsewhere therefore never make a project wait; they shorten what it
  can expect. A board that is paused or held (other than for a slot) has no cards coming. The hold bound does not change. A hold now says how many
  submissions it waits for (`more`).
- **Slot order:** landing batches, then a ready gate batch, then single runs. Strictly applied, a project with steady
  batches would starve another project's single run for good, so **projects take turns first**: one that had a slot while
  others waited comes after those that did not, and batch before single decides among the rest. Within a project a batch does not
  pass its single runs twice in a row, for the same reason (members of a failed batch run alone).
- **A held slot is never reserved.** Any run that is ready takes it at the next look; the holding runs then wait for the
  next slot, and the bound still counts from the oldest submission.

## Amendment 2026-12-11: fast checks first

A gate run that may join a batch first runs only its fast checks (typical duration at most 60 s; unknown counts as
slow), alone in its own worktree; only work that passes them joins a batch, which still runs the whole list. Batches
then fail less often and can grow. Wiki: [verification.md › Gate batches](../wiki/pages/verification.md#gate-batches).

## Amendment 2026-12-11: finding the culprit
A failed batch no longer makes every member run alone. The search for what broke it
([verification.md](../wiki/pages/verification.md#gate-batch-attribution)) goes: the failed checks on the target first;
the one member whose changes touch the failing test files; halves, down to one member; everyone left alone past
2·⌈log2 n⌉ runs.

- **A member alone is its own ordinary run, in its own worktree**, not a stack of one. The message to a builder, the base
  comparison and the line alarm then work unchanged, and "pinned on that member alone" holds by construction: the gate
  refuses to send anything from a run that has `batch`.
- **A half that passes clears the other half of needing a run of its own**, and **a pinned culprit explains the failure**:
  everyone not yet judged is then checked together once. One culprit in n costs about log2 n + 2 runs at most, on
  top of the run on main (none when its answer is kept). A second
  culprit shows when that run fails, and the search goes on.
- **All checks run on a half** (those that failed first, stopping at a failure), not only the failed ones, so "checks
  passed" keeps its meaning above: every check, on one tree. Checks main fails too are the exception: they are not run
  again, and a member that passes the rest ends `base-failing`.
- **Work that fails only together passes the gate.** Nobody's work is wrong alone, and landing checks the final tree:
  the second one to land meets the first there. A landing batch with both would fail for certain, so they land one at a
  time while their work stays the same. A flaky check can look like this too; the cost is one landing check each.
- The search lives in memory. A restart runs the gates' checks again, as it does for any running gate.
- Telemetry: `gate_batch` gains `part` (whole or part) and the outcome `main_fails`.
