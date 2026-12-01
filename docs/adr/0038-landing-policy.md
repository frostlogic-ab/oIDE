# ADR 0038: Landing policy: what oIDE may publish on its own

- Status: accepted
- Date: 2026-12-01
- Departs from: the build brief, where opening a pull request is always the user's click (Review,
  the Wall tile); builds on ADR 0006 (pull requests through `gh` from main), ADR 0035 (paths that
  always need a person) and ADR 0036 (the verification gate)

## Context
Autopilot takes a card a person approved on a board to a verified pull request without that person.
Its third station is landing. Until now every publication was a click: Open pull request, Push to PR,
Merge. For work that passed the verification gate the Open PR click adds nothing: the pull request is
where CI runs and where teammates and branch protection take over, and PR auto-fix already keeps an
open PR green.

Opening a pull request publishes code, under the user's own GitHub identity, to a remote other people
read. That is not something oIDE may do on a whim, nor something a repository may switch on for the
person who cloned it.

## Decision
oIDE publishes on its own only what this ADR lists, only under its conditions. Everything else stays a
person's click.

### What oIDE may publish on its own
1. **Open the agent's pull request, or push to the one already open** (this ADR). Setting
   `agents.landing.openPr: 'never' | 'verified'`, default `never`.
2. **Push a PR fix to the open PR** (PR auto-fix, 2026-11-29): only once the gate reached Verified
   again, or when the gate does not apply (ADR 0036). Unchanged.
3. Merging through the forge is out of scope here; the card "Opt-in auto-merge through the forge"
   extends this ADR with its own setting and conditions.

### Conditions for opening a pull request
`GitService.autoOpenPr(agent)` (`apps/desktop/src/main/services/git.ts`), called by
`VerificationService` only when an agent's verification becomes `verified`. In order:

1. Settings › Agents › "Open pull requests on their own" is on (`verified`). A local setting: nothing
   in a repository (`.oide/config.json`, `.oide/checks.json`) can switch it on.
2. The project is trusted.
3. The agent is a branch agent with its own worktree that exists (never the project folder), it is not
   working, paused or resolving merge conflicts, and its verification is `verified`.
4. The work needs no person (ADR 0035, `HumanPathsService`; a check that cannot answer counts as
   needing one).
5. The worktree still matches the fingerprint it was Verified on (not "Changed since verified"),
   checked again inside the push queue right before anything is committed or pushed. A fingerprint
   that cannot be computed counts as changed.
6. `gh` is installed and signed in, and the project has a git remote (`git.prAvailable`). Otherwise
   nothing happens and nothing is toasted; Settings says why the feature is idle.
7. This verified fingerprint was not handled before (`landing:<agentId>` in `ui_state`, the last 20).

It also stays away from: a PR a person closed or that merged (never reopened), and an agent with a PR
fix in flight (that push is PR auto-fix's, condition 2 above).

### What it does
- No pull request yet: `GitService.openPr`, the path of the button: commit leftovers for the agent,
  push the branch (a moved remote branch is merged, never rebased, never force-pushed), create the PR
  with the agent's `submit_for_review` draft or the project's template, all under `serialPush`.
- A PR already open that lacks some of the work: `GitService.pushToPr`. One that has it all: nothing.
- An info toast "Opened PR #12 for <title> (verified)" with View; the PR carries `openedBy: 'oide'`
  (Review: "Opened by oIDE after verification"; the tile's PR badge tooltip says the same).
- When the agent is linked to a board card: an oIDE comment (author `oide`) with the PR link.

### When it fails
One warning toast with the reason `gh` gave. The fingerprint is recorded before acting, so the same
failure is never tried again on later evaluations. The Open PR button stays.

### Never
A draft pull request for unverified work. A PR for work that is `failed`, `needs-person`, or changed
since it was verified. Anything in an untrusted project. A rebase or a force-push. A token read or
stored: every call is the user's own `gh` from main (ADR 0006).

## Consequences
- With the setting on, a card goes from approved to an open PR with CI running, with no click.
- The person who set up the gate (checks they accepted, a reviewer they switched on) decides what
  Verified means; landing only acts on it. Weak checks mean weak landings.
- Telemetry: `pr_auto_opened { outcome: opened | pushed | failed }` and the setting key
  `agents.landing.openPr`.
