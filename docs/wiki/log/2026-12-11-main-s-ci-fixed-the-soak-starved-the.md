## [2026-12-11] build | Main's CI fixed: the soak starved the git tests beside it

CI on `831445f` failed on windows-latest: one test of `packages/git/test/base-merge.test.ts` hit the 20 s timeout. The
merge did not touch that file or the code it tests. The same file failed the same way on `bf3ef28`, in another test.

- **Cause**: the runner has 4 CPUs and runs 2 test files at once. In both failed runs `m2-soak.test.ts`, which starts
  CLI processes without a pause for 60 s, was the other file, and for part of that time every git test ran 5-10 times
  slower. The two tests that timed out built two repositories each. Pinning both files to 4 CPUs reproduces the slowdown.
- **Fix**: the soak lowers its own priority (the CLIs it starts inherit it), and those two tests are split into four, one
  repository each. Every assertion and every time limit is unchanged. Numbers: [testing](../pages/testing.md#load-and-flakes).
