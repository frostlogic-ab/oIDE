## [2026-12-02] decision | ADR numbers come from pnpm adr:new; wiki:lint refuses duplicates

Parallel agents kept taking the same ADR number (0019, 0022 and 0023 on main; 0033 and 0037 again
on 2026-12-01, renumbered by hand). [ADR 0042](../../adr/0042-adr-numbers-come-from-a-script-and-lint.md)
makes it a tool: `pnpm adr:new "<title>"` (`tools/adr.mjs`) fetches `origin/main` and takes the
highest number on main, origin/main, every local branch and the working tree, plus one, then writes
the file from the template. `pnpm wiki:lint` now also fails on two ADRs with one number, an ADR whose
heading does not match its file, an `ADR NNNN` in `docs/` or `CLAUDE.md` that names no file, and a
link whose `ADR NNNN` text points at another number. The three historic duplicates are a frozen list.
Numbering at merge time (draft files renamed by a hook) was considered and not chosen: oIDE has no
single merge point. `CLAUDE.md`, `CONTRIBUTING.md`, the docs site's contributing page and the
[index](../index.md) say to use the script. Tests: `test/adr-numbers.test.ts`.
