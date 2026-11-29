# ADR 0026: Artifact agents end their turns Ready for review, and repo artifacts commit on request

- Status: accepted
- Date: 2026-11-29
- Departs from: build brief, status table ("Has a question: the turn ended (`result`) without the agent
  calling `oide.submit_for_review`"); artifacts store note "oIDE never commits artifacts".

## Context
An artifact agent (Artifacts › open view) is told never to call `submit_for_review`: it changes one
artifact through oIDE's MCP artifact tools and ends each turn with one to three sentences on what it
changed (agent-core `artifactContract`). Under the brief's rule every one of those turns ended as
**Has a question**. The Wall showed an amber "needs you" tile with a reply box, labelled
`project · project folder`, for an agent that asked nothing, worked in no project folder and had no
way to be closed off. When the artifact sits in the repository (`<repo>/.oide/artifacts/<slug>`), its
new versions are uncommitted files in the project folder, and nothing offered to commit them.

## Decision
1. **Status.** When an artifact agent's turn ends without an error and its final message asks the user
   nothing (`asksUser`, as in ADR 0016), the reducer returns **Ready for review**. A turn that asks
   something stays **Has a question**; an errored turn is unchanged. `reviewStands` covers these turns,
   so Resume goes back to Ready for review too.
2. **Tile.** The Wall tile of such an agent (`tileBodyKind` `artifact-review`) shows the agent's report
   and, for a repo artifact, how many files are uncommitted. Its actions are **Open artifact**,
   **Commit** (only when the artifact's folder has uncommitted files) and **Archive**. There is no
   Review diff, PR or reply box: the agent has no branch, and the conversation goes on in the
   artifact's Agent panel. The tile header names `artifact` instead of `project folder`.
3. **Commit on request.** `artifacts.commit` commits the artifact's folder, and only it
   (`git commit --only -- <folder>`), in the project folder on the branch checked out there, with the
   default message `Update the <title> artifact` and the artifact agent's `Oide-Agent` trailer. It runs
   under the store's per-artifact lock (no version is written meanwhile), and is refused while an agent
   of that artifact is working, when the folder has nothing to commit, when git ignores files in it (`git add` would leave them out silently), and
   for app-data artifacts. `artifacts.repoState` reports whether the artifact is committable and how
   many files are uncommitted. Commit is offered on the tile, in the Agent panel, and in the panel
   without an agent (work an archived agent left). oIDE still never commits an artifact on its own.
4. **Elsewhere.** Source control's "Ready to review" list leaves artifact agents out, and Review shows
   "Open artifact" for one instead of a diff, PR and merge.

## Consequences
- Artifact agents no longer count as "Needs you" after every turn; they count under Review.
- The "ready for review" notification fires for artifact agents, with their report as its body; the
  toast is skipped while the user is in that artifact's open view (the panel shows the report).
- Other changes in the project folder (staged or not) are never part of an artifact commit.
- Hooks and signing follow the user's git config, as for every commit oIDE makes.
