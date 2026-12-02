# ADR 0042: ADR numbers come from a script, and lint refuses duplicates

- Status: accepted
- Date: 2026-12-02
- Departs from: the build brief only in process: it asks for "a short ADR in `docs/adr/`" and says
  nothing about how the number is chosen. Follows the wiki log's fix for the same problem (one file
  per entry, `pnpm wiki:log new`).

## Context
Agents work in parallel, each on its own branch from the same `main`. Each read `docs/adr/`, saw the
same highest number and took the next one. When both branches merged, two ADRs shared a number:
0019, 0022 and 0023 on main today, and on 2026-12-01 0033 and 0037 collided again until four agents
renumbered by hand and fixed the cross-references ("0035 was taken…"). Card text telling agents to
"check main first" did not stop it; a sentence cannot see another agent's unmerged branch.

Two fixes were on the table:

1. **Number at creation, from a script**, and let lint refuse a duplicate.
2. **Number at merge time**: draft ADRs named `docs/adr/draft-<slug>.md`, renamed by a merge hook.

## Decision
Option 1. `pnpm adr:new "<title>"` (`tools/adr.mjs`):

- fetches `origin/main` (offline is a warning, not a failure);
- takes the highest number in `docs/adr/` across `main`, `origin/main`, every other local branch and
  the working tree, plus one. Other local branches count because an agent's unmerged branch already
  holds its number; on one machine running oIDE that is where the collisions came from;
- writes `NNNN-<slug>.md` from the template (`# ADR NNNN: <title>`, Status, Date, Departs from,
  Context, Decision, Consequences), created exclusively so two runs in one tree never share a file.

`pnpm wiki:lint` (CI runs it, and it is one of oIDE's own measured checks) now also fails when:

- two files in `docs/adr/` share a number;
- a file is not `NNNN-<slug>.md` or its first line is not `# ADR NNNN: <title>` with the same number;
- an `ADR NNNN` anywhere in `docs/` (except the immutable `docs/wiki/raw/`) or `CLAUDE.md` names a
  number with no file;
- a link written `[ADR NNNN…](…/adr/MMMM-….md)` points at another number, or any link into
  `docs/adr/` (including the docs site's GitHub links) names a file that does not exist.

The three historic duplicates (0019, 0022, 0023) are listed by file name in
`GRANDFATHERED_DUPLICATES` and stay: renumbering them would break every reference and the history.
The list is frozen; a third file on one of those numbers fails too.

Merge-time numbering was not chosen: oIDE merges branches locally, through the forge and by hand,
so there is no single merge hook to rename drafts; cross-references to a draft could not name its
number until it landed; and a rename in a merge commit is easy to lose.

## Consequences
- Two branches started from the same `main` on one machine get different numbers.
- Branches on different machines can still both take a number before either is pushed. Then the
  second one to merge fails `wiki:lint` on its merge with `main` (agents merge `main` before they
  submit, CI runs on the merge), and the fix is one rename: `pnpm adr:new` again, move the text.
- Abandoned branches leave gaps in the numbering. Gaps are harmless.
- A wrong reference (`ADR 0035` meaning 0033) fails only when the number does not exist or a link's
  text and target disagree; the check does not read titles in prose.
