## [2026-12-22] build | Worktree-cleanup and archive tests hold on a loaded computer

Two test files failed with assertion errors when other agents loaded the computer. `worktree-cleanup.test.ts` waited for
real git work with `vi.waitFor` and its default limit of one second; those waits now have 15 s, and check the folder
inside the wait. `archive.test.ts` compared the whole flow trail, but a wait of a second or more adds an `asked` event;
it now leaves the timed waits out, as `autopilot-line.test.ts` does. To reproduce, wait 1.5 s before the delete and
before the archive call. No product code changed ([testing](../pages/testing.md)).
