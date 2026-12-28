# Worktrees and review

## One worktree per agent

By default every agent gets its own [git worktree](https://git-scm.com/docs/git-worktree) on a new
branch `oide/<slug>` (the slug comes from the goal). Agents never touch your checkout, so you can
keep working in main while several agents work in parallel.

| Spawn > Work in | Worktree based on |
| --- | --- |
| New worktree from main (default) | The default branch (`origin/HEAD`, else `main`, `master`, ...) |
| New worktree from the current branch | Whatever your main checkout has checked out |
| Project folder directly | No worktree: the agent works in your checkout. Only one agent at a time. Bypass is allowed here when Settings > Allow Bypass is on, and then the agent edits your checkout without asking. |

Worktrees live in oIDE's app data folder (`<app-data>/worktrees/<project>`) or, if you prefer, next
to the repo (`<repo>.worktrees`), set in **Settings > Agents**. git runs with prompts turned off, so
it never waits for a password; your own credential helper and SSH agent are used as usual.

If a trusted project has a `setup` command in `.oide/config.json` (for example `pnpm install`), it
runs in each new worktree as a "Setup" step before the agent starts.

## What the diff shows

An agent's diff compares the point where its branch left the base with its working tree: committed
and uncommitted changes, plus new untracked files. That is what the tile's `+n -n`, Focus > Changes
and Review show.

## Overlaps

When two live worktrees change the same file, Source control shows a heads-up with both agents and
the files, and predicts whether their branches merge cleanly (`git merge-tree --write-tree`; only
commits count). **Ask an agent to reconcile** spawns an agent that combines the two branches.

## Staying up to date

Other agents keep merging into the base branch while an agent works. To keep conflicts small, oIDE
tells every worktree agent to bring its base branch in twice:

- **When it starts** a new task: `git merge <base>` (after `git fetch origin` when the base is
  `origin/...`), resolving any conflicts before it begins.
- **Right before it submits for review**: commit, merge the base again, resolve conflicts, re-run
  its checks, and report a check named **Up to date with &lt;base&gt;**, so the branch is ready to merge.

The agent only merges into its own branch; it never rebases, force-pushes or touches the base
branch or the main checkout. Agents that work in the project folder, or whose base is a bare
commit, skip this.

## The review loop

1. The agent finishes and calls oIDE's `submit_for_review` tool with a summary and the checks it ran
   (tests, lint, ...). Its tile turns blue: **Ready for review**.
2. In [Review](/guide/screens/review), read the diff and comment on lines.
3. **Send feedback to agent** sends all comments as one message. The agent revises and submits again.
4. When you are happy: **Open pull request** (through `gh`) or **Merge into main**
   (`git merge --no-ff`; on conflicts the merge is aborted and main stays untouched). Because the
   diff includes uncommitted work, oIDE first commits any uncommitted changes in the worktree on
   the agent's behalf (with the `Oide-Agent:` trailer), so what you reviewed is what gets merged.

## Checks oIDE runs

"Checks the agent ran" is what the agent says it did. oIDE can also run your project's own checks
(typecheck, lint, tests, build) in the agent's worktree and show what really happened, under **Checks
oIDE ran** in Review.

Declare them in `.oide/checks.json` in your project, or build the list in **Settings > Projects >
Checks** (**Suggest from scripts** offers typecheck, lint, test and build from your `package.json`):

```json
{
  "version": 1,
  "checks": [
    { "id": "typecheck", "name": "Typecheck", "command": "pnpm typecheck", "timeoutSec": 900 }
  ]
}
```

- **You accept the list first.** The commands run on your computer, so oIDE shows them ("This
  project's checks changed") and waits for **Accept** whenever the file is new or has changed, for
  example after a pull. Saving the list in Settings accepts it. Untrusted projects have no checks.
- **They run on submit.** When an agent submits for review and stops working, oIDE runs the checks one
  after another in its worktree; every check runs even if an earlier one failed. Turn this off in
  **Settings > Agents** ("Run the project's checks when an agent submits"). You can also press **Run
  checks** or **Run again** in Review, and **Cancel** a run. At most two runs go at once; others wait
  in line. A run stops if the agent starts working again, is stopped, archived or removed.
- **Each check ends passed, failed (with its exit code), timed out or cancelled**, with its duration.
  **View output** shows the last 64 KB as plain text. The Wall tile says "oIDE checks: 3 of 3 passed".
- **Changed since these checks ran** appears when the worktree's files changed after the run, so you
  know the result may be out of date.

## The verification gate

When an agent in its own worktree submits for review, oIDE can check the work before it tells you it
is ready, and send problems back to the agent instead of you. This is **Settings > Agents > Verify
work before review**.

1. oIDE runs your project's checks (the list you accepted above). Nothing runs when the project has
   none, the list is not accepted, or the project is not trusted.
2. If a check fails, oIDE sends the agent a message marked "Sent by oIDE": the failed checks, their
   exit codes and the end of their output. It tells the agent to fix the cause, never to skip, disable
   or weaken a test, check or lint rule, and to submit again. If the failure has nothing to do with
   the branch, the agent changes nothing and says so.
3. If the checks pass and you turned on **an independent reviewer**, a second agent reads the change
   (read-only, see "Request a review" in [Review](/guide/screens/review)). A failing verdict goes back
   to the agent as review feedback. The reviewer is off by default because it runs another agent on
   your Claude plan. (Adversarial review, a technique, does a similar job inside the agent's own
   session.)
4. When every step that ran has passed, the tile says **Verified** and you get the usual "ready for
   review" notice.

How far it goes, and who stays in charge:

- **At most 3 send-backs in a row** (Settings, 1 to 5). After that the tile says **Gate failed**, you
  get a notice such as "Fix login still fails its checks after 3 rounds. Over to you." and nothing more
  is sent.
- **You can step in at any time.** Sending the agent a message, **Stop**, **Pause**, **Send feedback**
  or **Ask agent to resolve** cancels whatever the gate is running and clears its state; the count
  starts again at your next message.
- **Plan limits are respected.** Each send-back is a normal message that waits for a free slot under
  Max running. If the agent or its account has hit its plan limit when a send-back is due, the gate
  stops with that reason and sends nothing; it never retries a limited agent.
- **No evidence, no Verified.** If no check ran and the reviewer is off, there is nothing to report:
  the tile is Ready for review as usual.
- It does not apply to agents working in your project folder, to artifact agents, or to projects you
  have not trusted. Only your own settings control it; nothing in a repository can turn it off.
- Review shows the steps under **Verification**, and **Changed since verified** if the files moved
  after the gate finished.

**Verified is evidence, not proof.** Checks only measure what your checks measure, and a reviewer can
be wrong. Unless you choose otherwise per project (below), oIDE never lands work because of it; you still
read the diff and decide.

- **Fix pull requests on their own** (on by default): an agent's CI or conflict fix for an open PR is
  pushed, and with the gate on that push waits until the work is Verified (or the gate does not
  apply). A failed gate leaves the push to you.

### How work lands

Each trusted project has one choice, in **Settings > Projects > How work lands** (on this computer only;
nothing in the repository can change it):

- **Manual** (default): nothing lands without a click.
- **Pull request**: once the work is Verified, and the files have not changed since, oIDE opens the pull
  request itself (the same as clicking Open PR), or pushes to the one already open. The toast offers View,
  Review says "Opened by oIDE after verification", and if `gh` refuses you get one warning and the Open PR
  button stays.
- **Merge into main**: no pull request. Oldest first, oIDE merges main into the Verified
  work, runs your project's checks on that merged tree, and merges it into main and pushes only if they pass
  and the work is still exactly what was verified. It needs declared checks, never force-pushes or rebases,
  and each merge's notice offers **Revert this merge** (a revert commit). If the remote refuses the push (a
  protected branch), oIDE stops merging for that project, tells you why once, and suggests Pull request.
  With several Verified changes waiting, oIDE checks up to four of them together in a worktree of its own and
  lands them all when the checks pass; when they fail nothing lands and each goes one at a time. **Check up to
  N Verified changes together** sets how many; 1 is always one at a time.

In every mode: never for work that failed, needs a person or changed since it was verified, never for a
card in Won't do, never in an untrusted project. Review's summary says which applies: "Will land as a pull
request" or "Will merge into main once checks pass".

### Letting GitHub merge verified pull requests

oIDE never merges a pull request itself. Per project, it can ask GitHub to merge one once GitHub's own
rules pass: **Settings > Projects > How work lands > Pull request > Ask the forge to merge verified pull requests** (off by default, on
this computer only, trusted projects only; the first time you turn it on, oIDE asks you to confirm).
Pick the merge method (Squash by default, Merge commit or Rebase).

oIDE then runs `gh pr merge --auto` for a pull request when all of these are true:

- oIDE opened it for the agent (Open PR, or on its own), and it is open, not a draft;
- the agent's work is Verified, and the pull request's latest commit is exactly that verified work;
- the work touches no path that always needs a person;
- the base branch requires at least one check or review. Without any, GitHub would merge at once, so
  oIDE does not ask, and Settings says so ("main has no required checks: GitHub would merge at once.").
  For a repository only you work in, **Merge even without required checks** lifts that guard.

GitHub does the merge when its required checks and reviews pass; the agent is then archived as merged.
If a commit that was not verified reaches the branch (you pushed, or a CI fix is on its way), oIDE turns
auto-merge off again, and asks again once the new work is Verified. The PR badge shows **Auto-merge on**,
and Review lets you **Turn off** auto-merge for that pull request. If `gh` refuses (auto-merge is not
allowed in the repository, or the method is not), you get one warning, and oIDE waits before trying again.

## Screenshots as evidence

For work you can see, a picture says more than a diff. When a task changes what a user sees and the
agent can run the project's dev server, it captures the changed screens with oIDE's `capture_page`
tool and hands them over with its review:

- Review shows them under the checks, under **Evidence**, with the agent's caption under each; click
  one to see it large. The Wall tile says how many ("3 screenshots").
- With the independent reviewer on, the reviewer gets the screenshots too and is asked whether they
  show what the task asks for.
- In the modes that ask, each capture asks you first (`Capture http://localhost:5173/settings`).

What oIDE will and will not do:

- It opens only pages on this computer (`http://localhost`, `http://127.0.0.1` or `http://[::1]` with a
  port). It never starts the dev server for the agent.
- The page opens in a hidden, sandboxed window with its own empty session: none of your cookies or
  sign-ins, no camera, microphone or notifications, no downloads, no pop-ups. A page that redirects to
  another site is cut off, and nothing it loads can come from outside this computer (so web fonts from a
  CDN do not show).
- The images stay on your computer, in the agent's folder in oIDE's app data (never in the repository),
  and are deleted with the agent. A screenshot can show data from your development database; it is
  never uploaded or sent to analytics.
- At most 20 captures per agent turn and 10 screenshots per review. Not available in oIDE in a browser.

## Cleanup

After a merge, the worktree is removed according to **Settings > Agents > Clean up** (after 7 days,
right away, or never). Removing an agent can delete its worktree too. On Windows, removal retries
while files are locked. Worktrees no agent owns any more are reported at startup as orphaned; remove
them from Source control.

## Commits by agents

Commits made from inside oIDE carry an `Oide-Agent: <name>` trailer, so Source control and Files can
say which agent made them.

If your project uses [Conventional Commits](https://www.conventionalcommits.org/) (oIDE looks for commitlint,
release-please or semantic-release, then at your recent commits), agents are asked to write their commits that way. A
merged branch keeps its own commits, so your release notes can be made from them.

Internals: [git-worktrees](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/git-worktrees.md).
