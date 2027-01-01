## [2027-01-01] build | The tests that kept the release PR red

`ci.yml` runs on pull requests only, and work lands on main as a merge, so main's unit tests run on the release PR. There (#225)
both runs of 2026-12-31's main failed on all three systems.

In both runs:

- `record.test.ts`, everywhere: the recorder's copy of the research subagents' prompts (`tools/fake-claude/record.mjs`) lacked the
  sentence about PDFs.
- `test/integration/research.test.ts` (`web_read`), Windows: the test registered the agent while its own launch did.
- `ssh-run.test.ts`, Windows: nothing caught the `ECONNRESET` of an `ssh` that was ended.
- `test/integration/vault.test.ts`, macOS: the system's own `__CF_USER_TEXT_ENCODING` counted as something oIDE passed on.

Now and then:

- `web-read-pdf.test.ts`, Windows: `find` in a text built to be costly held main for 565 ms at a time; the limit is 500.
- `web-capture.test.ts`, macOS: the camera's answer came after the page was read.
- `web-vault-mcp-tokens.spec.ts`, Ubuntu (2 of 8 runs): it expected a passphrase prompt that an unlock in the same tab makes needless.

In the app only the search changed: `find` in a PDF now pauses every 50,000 characters instead of 200,000, which holds main about a
quarter as long each time and takes as long in all ([ADR 0072](../../adr/0072-research-agents-read-web-pages-word-for-word.md)).
The rest are fixes of tests; what they have in common is in [testing](../pages/testing.md#load-and-flakes).

Checked on Linux only. Each race was made to fail there first (a slow registration, a slow camera, a reset connection, a tab
confirmed before the click); the macOS variable could not be. The next run on the release PR says whether all of it is gone on
Windows and macOS.
