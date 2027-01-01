# Testing

How oIDE is tested. Each section is owned by the package that needs it; add a section rather than
rewriting others. Related: [agent-supervisor](agent-supervisor.md), [cli-integration](cli-integration.md).

## Typecheck and lint

- `pnpm typecheck` (turbo) runs every package's `tsc --noEmit` on TypeScript 7 (the native compiler,
  root devDependency `typescript`). `packages/language-servers` calls the root `tsc` by path, because
  its own `node_modules/.bin/tsc` is the TypeScript 5.9 it ships for tsserver.
- `pnpm lint` (ESLint with typescript-eslint, untyped `recommended` rules) needs the TypeScript
  compiler API, which TypeScript 7 does not ship. `.pnpmfile.cjs` gives typescript-eslint's packages
  TypeScript 6 (`@typescript/typescript6`) of their own
  ([ADR 0023](../../adr/0023-typescript-7-with-typescript-6-api-for-tools.md)).
- Editors: the workspace's TypeScript 7 has no tsserver, so editors use their bundled TypeScript or
  TypeScript 7's own language server (VS Code's "TypeScript Native Preview" extension).

## Unit and integration tests (Vitest)

- `pnpm test` (root `vitest.config.ts`): co-located `packages/*/src/**/*.test.ts`, plus `packages/*/test`,
  `tools/*/test`, `test/`. Default timeout 20 s.
- **Run unit tests from the repository root, with path filters** (`pnpm vitest run apps/desktop/src/main/handlers/artifacts.test.ts`):
  the settings (20 s timeout, `test/setup/env.ts`, a third of the CPUs) live only in the root config. A run started in
  `apps/desktop` gets them too, through `apps/desktop/vitest.config.ts` (it merges the root config and roots the run at
  the repository); before it, Vitest's defaults applied there (5 s, no setup file, a worker per CPU) and tests that pass
  in `pnpm test` timed out under load.
- **No background git** in tests: `test/setup/env.ts` sets `maintenance.auto=false` and `gc.auto=0`
  through `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n` (whichever global config file a test picks; oIDE's git
  runner appends its own pairs after these), so a commit, fetch or merge does not leave a detached
  `git maintenance run --auto` competing for CPU or holding a temp repository open (EPERM on cleanup).
- Agent tests never need a Claude login: they run against `tools/fake-claude`.
- `test/no-credentials.test.ts` fails the build if a Claude credential location appears in code.
- `test/setup/env.ts` (Vitest `setupFiles`) makes the machine irrelevant: `TMPDIR`/`TEMP`/`TMP` point
  at the *real* path of the run's own temp folder ([Load and flakes](#load-and-flakes)),
  and git runs with no system or global config (`GIT_CONFIG_NOSYSTEM`, an empty
  `GIT_CONFIG_GLOBAL`). Without it the suite passed on a developer's Windows machine but failed on
  GitHub's runners: macOS's `/var/folders` is a link to `/private/var` and Windows runners use an 8.3
  short temp path (`RUNNER~1`), so paths git reports never matched the ones tests built; and the
  Windows runners' `core.autocrlf=true` turned merged files into CRLF. Tests that need a git identity
  set it on their repo or swap `GIT_CONFIG_GLOBAL` themselves.
- To run under CI-like conditions on Windows: point `TEMP`/`TMP` at a junction to your temp folder, set
  `GIT_CONFIG_GLOBAL` to an empty file and `GIT_CONFIG_SYSTEM` to a file with `core.autocrlf = true`.
  The suite must pass like that (and, with `setupFiles` removed, it shows the failures above).
- Tests that rely on Windows path rules (`PATHEXT`, UNC) are `it.runIf(process.platform === 'win32')`
  or assert something that holds on every OS.

### Load and flakes

Measured checks ([verification](verification.md)) run the suite (`pnpm test:check`: `vitest run` that also
writes a JSON report to `test-results/oide-check-test.json`) on every submit, up to two runs at
once, while other agents work. A test that passes only on an idle machine sends good work back
through the gate, so the suite must pass under load.

- **The gate reruns only the failing files.** When the Test check fails, the gate reads that report and
  runs each failing file again on its own, one at a time (`pnpm vitest run --maxWorkers=1 <file>`); all
  pass, and the check is `flaky` instead of a send-back. That is the check builders used to run by hand
  ("these files pass when run alone"), in seconds instead of a second full run
  ([verification](verification.md#rerun-only-the-failing-test-files-rerunfiles)). A failure outside the
  test files (unhandled errors, a missing report) still reruns the whole suite.

- **The gate waits for the machine and does not blame the builder for load.** A gate run starts only
  while the CPU is under 85 %, one at a time while two or more agents work; a run that was cancelled, hit
  its timeout, took more than twice its usual time (and 30 s more), or failed only with timeouts, `EPERM`/`EBUSY` or a
  worker that could not start (and no assertion failure) is retried after 2, 5, then 15 minutes instead
  of going back to the builder. Two agents failing the same test files within an hour raise one "The
  line has a problem" alarm ([verification](verification.md#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm)).
  So a test that fails only under load costs minutes, not a round; it is still worth fixing, and an
  assertion message is what tells the gate a failure is real.
  Tests: `checks.test.ts` (capacity and classification, with a stubbed `machine`), `check-failures.test.ts`,
  `line-alarm.test.ts`, `machine-load.test.ts`, and `verification-machine.test.ts` (several agents; the
  retry timers are fake `setTimeout`, the gate's async steps run on real immediates).

- **Each run has its own temp folder** (`test/setup/run-temp.ts`, the root config's `globalSetup`, so runs started in
  `apps/desktop` get it too). Before the workers start it makes `oide-vt-XXXXXX` in the temp folder (a short name, for
  Windows' path limit) and points `TEMP`, `TMP` and `TMPDIR` at it; the end of the run deletes it with everything the
  tests left in it. Before this, leftovers piled up to 1.38 million entries in one `%TEMP%` (2026-12-22), and
  file-writing tests hit their 20 s limit there. A test should still remove what it makes, but a folder it leaves no
  longer outlives the run.
  - A killed run leaves its folder. The next run deletes `oide-vt-XXXXXX` folders older than a day, and nothing else;
    a run that stays open (`pnpm test:watch`) touches its folder every hour so that it never looks old.
  - A delete that fails (a file still held on Windows) is tried once more when the process exits and never fails the
    run; what is left waits for that sweep.
  - Fixed names that tools share between runs, such as Node's `node-compile-cache`, can still appear in the temp folder.
  - Tests: `test/run-temp.test.ts`.
- **CSS**: Vitest empties every CSS import. The one exception (`css.include` in `vitest.config.ts`) is the kit's tokens read
  as text, `@oide/ui/tokens.css?raw`, so a contrast test checks the real colours.
- **Worker limits** (`vitest.config.ts`): a third of the CPUs (at least 2), a quarter when
  `OIDE_CHECK_RUN=1` (`ChecksService` sets it on every check command). Vitest's default (one per CPU but
  one) let one run fill every core, and tests that start processes (git, fake-claude, node) starved
  their own children. Half the CPUs was still too many for two plain runs at once beside other work.
  `--maxWorkers` on the command line still wins.
- **`pnpm test:stress`** (`tools/test-stress.mjs`) is the guard: it runs the suite twice at once (as
  check runs, `OIDE_CHECK_RUN=1`) and fails on any failing test, or on any test whose outcome differs
  between the runs (a file that failed to load counts). Options: `--rounds <n>`, `--parallel <n>`,
  `--hog <threads>` (busy-looping threads standing in for other agents), `--plain` (plain `pnpm test`
  runs), and anything else goes to `vitest run` (a filter: `pnpm test:stress --rounds 10 --hog 16
  test/integration/board-follow.test.ts`). Reports and each run's output land in a temp folder it prints.
  Run it before adding tests that start processes, touch files other services read, or wait on time.
- **Main held by the Test check while CI was green (2026-12-10).** The card's excerpt did not name the failing
  test. One of four full runs here failed, at 100 % CPU: `no-credentials.test.ts` hit the 20 s timeout. It read
  1,100 source files one by one, and the first read of a just checked-out file is slow on Windows (likely
  the virus scanner); the base check uses a fresh worktree every time ([verification](verification.md)).
  It now overlaps its reads (18.5 s → 4.4 s and 6.8 s → 0.4 s on fresh copies). A run with only a timeout
  should also have been `unknown`, not "main fails", but two passing tests printed expected errors that
  look like code failures (`TypeError: boom`, `expected number to be >0`), and the excerpt started at one
  of them. They now capture what they print and assert it. Since 2026-12-11 the gate and the base comparison
  read only the runner's failure report (`Failed Tests`, `Failed Suites`, `Unhandled Errors`) when Vitest
  printed one ([verification](verification.md), `failureOutput`), so such lines no longer count. Still, a
  test that provokes an error on purpose captures it (`vi.spyOn(console, 'error')`) and asserts it: output
  without a failure report (a crashed run, another runner) is read whole.
- **Causes found and fixed (2026-12-02)**, on a 32-CPU Windows machine that other agents were using
  at the same time: 3 rounds of two runs plus 16 hog threads gave 43 failures before the fixes.
  - *Worker oversubscription*: git tests (`packages/git` repo, worktrees, pull-diverged,
    merge-autostash; `pr-watch` Push to PR; conformance review-merge) and fake-claude integration
    tests (archive, reviewer, main-services, autopilot-line, reviewer-readonly) timed out. Fixed by
    the worker limits. A local `git push`/`fetch`/`clone` on Windows starts `git-receive-pack` through
    MSYS `sh.exe` and takes 1–2 s even idle; that is why the `remote` tests take 5–7 s each.
  - *Windows replace-while-open*: a rename cannot replace a file that any handle has open, so a board
    write failed with `EPERM` whenever a reader (the UI, board follow, card changes) had `board.json`
    open at that moment; the card never moved (`board-follow.test.ts`). The artifacts store and
    `.oide` files now replace through `renameReplacing` (`packages/store/src/util.ts`): on Windows it
    retries `EPERM`/`EACCES`/`EBUSY` with short waits, at most 5 s.
  - *Genuinely slow tests*: with the limits, the heaviest tests still ran 3–4 times slower whenever the
    whole machine was busy (both parallel runs slowed down together: other agents, not the suite).
    They take 5–8 s on an idle machine, too close to the 20 s default, so these blocks have 60 s, each
    with a comment saying why: `packages/git` repo `remote` and `pullDiverged` (local push, fetch
    and clone), and the integration `reviewer` and `main-services` suites (every main service plus
    several fake CLIs and worktrees). No other timeout was raised.
  - *Temp-folder cleanup*: deleting a folder a git process just searched can fail with `EPERM` on
    Windows for a moment; `file-search.test.ts` and `pr-watch.test.ts` (its real-repo `openPr` block)
    retry longer and then leave the temp folder.
  - *Wall-clock dependence*: fake-claude's `slow` scenario was 400 timers of 25 ms, 20 s and more under
    load; it now streams for about 10 s by the clock. The ACP driver's "holds the first prompt" test
    slept 400 ms and then read the replayer's log (not even written yet under load); it waits for
    `init`. The M2 soak test read the launch record right after the last resume, but a resume shows its
    idle status as soon as the CLI is spawned, before the CLI records its argv; it waits for the record.
- **The M2 soak "Timed out waiting for agt-… → condition" was a lost MCP call**, not a slow turn (2026-12-10): the
  MCP server's idle timeout reset a connection with a call waiting on it ([mcp-server](mcp-server.md#transport-and-security)),
  fake-claude ended the turn with `fetch failed`, and the test waited 60 s for a status that could not come. To
  reproduce load like this, pin several soak runs to a few CPUs (processor affinity); hog threads were not enough.
- **The first Chromium start on a CI runner is slow** (2026-12-11): the first render of `design-render.test.ts` took
  12–28 s on ubuntu-latest, the next ones 2–3 s, and once it passed the export's 30 s limit. Chromium's start now has
  its own limit ([web-mode](web-mode.md#design-export)). To reproduce, point the renderer at a script that sleeps
  35 s and then runs Chromium.
- **`web_capture` on the web server** has `server/web-capture.test.ts` and `test/integration/web-capture.test.ts`. Their "public" web is
  `web-capture-test-site.ts`: names from a table, every connection to a public address sent to one local HTTPS server, and a TCP and a UDP port on
  loopback that note every contact. Without a Chromium (`OIDE_TEST_CHROMIUM`, or an installed one) those tests are skipped with a warning. They
  start Chromium once to see whether its sandbox runs, and go without it only where it cannot. On Linux they also look for processes left behind.
- **The M2 soak starved the test file beside it** (2026-12-11): on windows-latest (4 CPUs, 2 workers)
  `base-merge.test.ts` took 85-93 s instead of 40 s in four of the five runs read where `m2-soak.test.ts` was in the
  other worker, and twice one of its tests hit the 20 s timeout. The soak now lowers its own priority, which the CLIs
  it starts inherit, and the two tests that timed out, which built two repositories each, are four. Pinned to 4 CPUs
  beside the soak, those two took 5.1-5.4 s before the priority change and 1.9-2.2 s with it; the soak still ran
  about 500 cycles (531 before). A test that loads the machine on purpose does the same.
- **A poll cannot see a short state** (2026-12-12): since the gate says `checking` the moment the agent submits its
  fix ([verification](verification.md)), a fake-claude fix turn leaves `fixing` within milliseconds, and the
  `board-follow.test.ts` gate test, which polled every 25 ms, missed it on ubuntu-latest. A test that must see a
  passing state reads it from the emitted `agents.summary` events (as `verification-gate.test.ts` does), and what
  was true at that moment from what was emitted before it (here the board version saved last). To reproduce, add a
  400 ms pause to the poll.
  The same test failed again (2026-12-14, `eee3ceb`): the card is linked after the agent started, and on a slow
  runner the fake agent submitted before board-follow moved the card, so the version before `checking` still said
  Approved. A test that links a card to a running agent holds the agent at its permission prompt until the card
  shows the start, then answers it.
  The lower priority was not enough: the same file timed out beside the soak again (`3adc5fb`, one test 23.8 s, usually
  about 1 s). Without stored timings Vitest starts files by size, largest first, and these two are nearly the same size,
  so with 2 workers they almost always ran together. On 4 CPUs or fewer the soak now starts last (`SoakLast` in
  `vitest.config.ts`): the last files take milliseconds, so it runs alone. Larger machines keep Vitest's order, so a
  gate run does not end with a minute of only the soak.
- **A click on a disabled button is lost, and a longer `waitFor` after it does not help.** `fireEvent.click`
  does nothing on a button that is still off while something loads, so wait until it is on before clicking
  (`openPlanBuild` in `Artifacts.test.tsx` waits for Start planning). To check a test for this, delay the
  mock's answer by 150 ms: it should still pass.
- **A service that polls needs a clock the test holds** (2026-12-28): the "overloaded machine" tests in `checks.test.ts` let
  the service look every 10 ms and slept 20 to 40 ms, so on a busy computer a look fell between two steps of a test. They
  now hold the service's timers and clock (`stopTheClock`) and say when it looks (`lookAgain`). That nothing started is read
  from the queue (`svc.waits`), not from commands that have not run yet. `vi.waitFor` moves fake timers by its interval at
  each try, so the poll there is a minute, longer than a test may take.
- **A screen is drawn before it listens to its store** (2026-12-28): zustand subscribes in an effect, and on a slow runner that runs
  after `findBy…` has returned. A click that only changes a store then shows nothing at once: wait for what it changes
  (`await waitFor(() => expect(banner()).toBeNull())` in `AgentPanel.test.tsx`, which failed on windows-latest). To reproduce, make
  `setImmediate`, which React's scheduler uses, 3 ms late in a setup file.
- **Wait for what stays true, not for a moment on the way** (2026-12-28): a test in spannercg's `cloud.test.ts` waited for one sync
  of a project that is always synced twice (once after the start, once for the press). That was true for some 35 ms, so a slow
  poll missed it and then waited 30 s for nothing. Wait for the final list, and hold the first job (`jobsDo('hold', true)`) to
  test the other order. To find such a wait, give that one `vi.waitFor` an `interval` of a second: it should still pass.
- **On Windows a file written right after a folder is watched can go unreported** (2026-12-30): `@parcel/watcher` says so a moment
  too early there ([reliability](reliability.md#the-file-watcher-process)). `watcher-process.test.ts` wrote its file once and then
  waited 20 s for nothing. `expectReports` there now writes it again until it is reported, on Windows only: elsewhere one write must
  be enough. A test that expects silence (`.git`, `node_modules`) first waits for a report, or its silence proves nothing. To
  reproduce without Windows: Node for Windows and the `win32-x64` package run under Wine; keep two CPUs busy and write as soon as
  `subscribe` ends (13 of 48 such writes were never reported, and none of the 48 later ones).
- **Registering an agent that is still starting gives it two secrets** (2027-01-01): a test that calls
  `h.services.mcp.registerAgent` to get an MCP client can meet the agent's own launch doing the same. The later one counts, so
  the client got "Missing or wrong secret", on Windows runners every time. Wait for the end of its first turn first
  (`ready-for-review`). oIDE itself never launches an agent twice at once. To reproduce, let `registerAgent` wait 300 ms
  before it writes its file.
- **What only one system does** (2027-01-01): on Windows a program that is ended resets its connections, so a test's server needs
  an `error` handler on every socket, or Vitest reports an uncaught `ECONNRESET` (`silentServer` in `ssh-run.test.ts`). Node has
  `__CF_USER_TEXT_ENCODING` in its environment on macOS, and `LOGONSERVER` and `USERDOMAIN` on Windows, whatever it was given:
  a test that looks at a process's environment leaves them out (`test/integration/vault.test.ts`).
- **Passing only when the test, or the system, is quick** (2027-01-01): after an unlock in a browser tab `vault.confirmTab` takes some
  0.3 s more, and `web-vault-mcp-tokens.spec.ts` expected the passphrase prompt that comes only before it ends. It now waits
  for that answer. A web capture reads a page one second after it loaded, and on a Mac the camera can answer later: the page
  in `web-capture.test.ts` (`/rules`) now ends only once it has every answer.
- **Rules**: wait for an event or a state, never for a fixed time; a test that needs a git repo, a temp
  folder or a port makes its own; on Windows, expect a file another part of the app reads to be open
  at any moment. Raise a timeout only where the work is genuinely slow, with a comment saying why.

## Main-process integration (`test/integration/`)

The whole services layer of `apps/desktop/src/main` runs in plain Node, no Electron:
`createCoreServices({ ctx, platform, terminals })` with a fake `Platform` (reversible cipher instead of
`safeStorage`, trust answer, captured notifications, no watchers) and `registerDomainHandlers` on a real
`IpcRouter`, so every call goes through the Zod-validated contract exactly as the renderer's.
`harness.ts` builds a temp git repo (`makeRepo`), a temp userData, and `call(command, input)` /
`fails(command, input)` (returns the error code). The CLI is `tools/fake-claude` via
`Platform.cliPathOverride`. Test files import the protocol by relative path (the root has no
`node_modules/@oide`).

After a remove, an archive or a pool drop, assert that a worktree folder went with `await deleted(h, path)`, never
`expect(existsSync(path)).toBe(false)` at once: on Windows a folder can still be held for a moment after the call
returns, and oIDE then queues the delete and retries it in the background ([git-worktrees](git-worktrees.md)). The
helper waits, runs the queue's retry (or the cleanup tick for a `wtcleanup:` intent) every half second, and still fails
after 30 s when the folder would stay for good; `worktree-cleanup-durable.test.ts` checks both with a stubbed delete.

Nothing in a unit test may load the `electron` package unmocked: outside Electron its `index.js`
downloads the binary when `node_modules/electron/dist` is missing (a fresh worktree), and two workers
doing it at once fail with os error 183. `confirmNative` answers Cancel in plain Node before importing
it (`process.versions.electron` unset); a test that needs Accept sets `setConfirmOverride`. Modules that
import `electron` at load time (`electron-platform.ts`, `page-capture-window.ts`) are tested with
`vi.mock('electron')`.

`main-services.test.ts` covers: a handler for every command in `Commands` (shell.* need Electron); open a
repo (non-repo → `not_a_repo`) → spawn (worktree under `<userData>/worktrees`, branch `oide/<slug>`) →
permission prompt on the summary (wrong id → `not_found`, Always saves `Bash(npm test)` to
`.oide/permissions.json`) → `submit_for_review` → `git.diff` and tile diff counts → files tree/read and
path guard (`forbidden_path`) → review comment + `sendFeedback` (one review-feedback message, comments
marked sent) → second turn → commit in the worktree → `git.mergeLocal` → the agent is archived when Merge
answers, and cleanup "Right away" removes worktree and branch after, in the background; `.oide/setup` runs only after the project is trusted; Bypass refusals;
the Max running queue (2 attempts, max 1); resume with `--resume <same session id>` after a simulated
restart (`--fake-record` argv check); artifacts preview URL resolution, picked-file rule for imports,
custom model keys stay in the secret store and never appear in `settings.get`.

`autopilot-line.test.ts` drives the whole Autopilot line in one run, with a fake forge: a `FakeForge` class
answers the `gh` command lines a real `GhCli({ run })` sends (`pr view|create|merge`, `api` for the base
branch's rules, `repo view`), keyed by head branch, reading heads from a bare origin oIDE really pushes to
([autopilot](autopilot.md#the-line-end-to-end)).

## Milestone gate tests (`test/gates/`)

Automated proof for each milestone gate, on the same plain-Node services layer as
`test/integration` (real IPC router, fake `Platform`, tools/fake-claude; never the real CLI).
`helpers.ts` adds `gateHarness` (cleanup per test), `driveTo(h, id, status | predicate)` (waits,
clicking "Allow once" on every prompt; `answer: 'deny'` to deny) and the harness options
`platform` (e.g. a `fetch` for a local marketplace), `onEvent`, `keepEvents: false` and
`emitErrors` (events dropped by their schema). `marketplace.ts` builds a third-party extension
tarball (`@acme/oide-textkit`, stdio MCP server `textkit`, tool `text.reverse`, risk `read`) and an
index entry with its real sha512, served through `Platform.fetch`.

| Gate | File | What it proves | Result (2026-11-25) |
| --- | --- | --- | --- |
| M2 | `m2-soak.test.ts` | 6 agents, 3 projects, Max running 3, single + routed. Each agent loops tools, allowed and denied prompts, subagents (with a subagent prompt), review + feedback, `/compact`, rate limit → Stop → Resume (`--resume`), replies, for `OIDE_SOAK_MS` (default 60 s; `OIDE_SOAK_DEBUG=<file>` logs samples). Checks: no queue launch beyond Max; CLI processes read from the OS (command line marker; PIDs are reused on Windows) never exceed one per agent and none outlives its `--resume` replacement; store events = renderer events (same seqs, no duplicates); every turn's `result`; stored summary = supervisor; no dropped emits; heap bounded (retained heap: a full GC before each 1 s sample, through `--expose-gc` set at run time, so V8's collection timing cannot fail it; raw `heapUsed` swung past 160 MB on CI with no leak); after remove + quit no CLI process, MCP endpoint, pending prompt, supervisor or process listener, socket, server, child or timer handle beyond the baseline. | pass: 60 s ≈ 1,350 cycles, 176 launches (170 `--resume`), ≤ 6 alive, ≈ 25,700 events, heap ≈ 63 → 94 MB |
| M3 | `m3-spawn-to-merge.test.ts` | Spawn → agent commits `committed.txt` (trailer) and leaves `pending.txt` → Review diff lists both → comment + feedback → second turn edits `pending.txt` → Merge locally → branch on main with the agent attribution. | pass, both tests: everything Review showed (the commit and the uncommitted `pending.txt`) is on main (B1 fixed on main: merge commits pending work). Accepts either B1 fix (commit before merge, or refuse then `commit-all`). |
| M4 | `m4-oide-portable.test.ts` | Origin repo commits `.oide/{config,permissions,techniques,extensions}.json`; two userData dirs with different global defaults clone it, install the extension from the index, trust it: identical normalized argv (`--fake-record`), `--mcp-config`, env key names and first message; plan is the project's (mode, preset, allow/deny, techniques, extension). Untrusted third machine: `--setting-sources user --strict-mcp-config`, own default mode, no allow rules, no extension, no techniques, no setup; deny rules and preset still apply. Trusting it gives the same plan. | pass, including the Spawn defaults: `settings.forProject` (what the Spawn screen uses) gives the project's mode and preset, the mode only when trusted. |
| M5 | `m5-extension-tool.test.ts` | Index → install (integrity checked; a tampered tarball is refused with `install_failed`) → enable for project A → agent's `--mcp-config` has the stdio server, `--allowedTools` the tool → fake-claude starts the server, `ToolSearch` + `mcp__textkit__text_reverse` → result (from the server's own PID) in the transcript; server ends with the CLI; project B's agent has no such tool. | pass |
| M6 | `m6-artifacts.test.ts` | Design artifact as a Spawn context chip → `artifacts_read` (pre-allowed) + `artifacts_create` (asks) over the agent's MCP endpoint → doc artifact by `agent:<id>` → "Agents using it" (`read` on the design, `create` on the doc) → user `artifacts.save` = version 2 (author `user`). Also "Give to an agent" on a running agent. | pass |

### Gate batches soak

`test/gates/gate-batch-soak.test.ts`, with its world in `gate-batch-world.ts`: the guard for
[gate batches](verification.md#gate-batches), whose bugs are rare interleavings, not the main path. Real temporary
repositories and the real `GitService`, `ChecksService`, `GateBatchService`, batch worktree, base runs and
`VerificationService`, wired as `core.ts` does (fixtures from `local-landing-testkit.ts`). Fakes: the supervisor (a map of
summaries; builders answer with timers) and the check command.

- **A seeded plan** (`makePlan`): 10 to 20 agents submit at random times; some work breaks `lint` or `test` (a marker
  file), some pairs break `test` only together, two agents may write the same file (they conflict once stacked). A culprit
  told of its failure fixes it, needs two rounds, changes nothing, gives up or keeps working. In the middle of batches:
  a message to a member (it works and submits again), a stop (sometimes resumed), a person's edit, main moving once
  (sometimes breaking `lint`), and one restart (services disposed in `core.ts` order and rebuilt on the same database
  and folders, then `recover`). The fake check also gives load symptoms (`EPERM`) or hits `lint`'s 1 s timeout on a
  seeded schedule. The services' clock runs 120 times faster than the timers, so a slot held "up to a minute" is held
  for half a second; a run of `test` alone takes at least as long as stacking the batch beside it (a real suite takes
  far longer than git). Git and timers still pick the exact interleaving: a seed replays the story, not the microseconds.
- **A ledger**: every run of the fake check notes its tree (whose work was on it) and why it ended. Its output starts
  with `run #n`, so a `check-failure` is judged by the runs it quotes, not by what the services say about themselves.
- **Invariants**, after every event and at the end; the first broken one ends the seed with its name, the seed, the
  last 60 events and the replay command:

  | Invariant | Holds when |
  | --- | --- |
  | `one-member-per-send-back` | Every run a `check-failure` quotes had one member on its tree, in that agent's worktree. |
  | `only-culprits-fix` | Only an agent whose own work fails is sent a failure, is `fixing`, or is handed over for anything but the machine. |
  | `verified-is-clean` | No Verified agent's own work fails a check. |
  | `one-batch-at-a-time` | No agent is in two batches, or on two batch trees being checked, at once. |
  | `no-round-without-failure` | A round never exceeds the send-backs, and each send-back quotes a run that failed because of the work (load, a timeout, no answer or main's failure never count). |
  | `everyone-settles` | Nothing stays `checking`; each ends verified, fixing (culprits only), base-failing (only after main broke) or failed with a reason; a person's stop ends with no gate. |
  | `restart-requeues` | Every member of the batch the restart cut short is queued again. |
  | `no-leftover-worktree` | After the last quit, the next start's sweep leaves nothing in `gate-batches/` and git knows no such worktree. |
  | `batches-save-runs` | With 10 agents or more, under 20 % culprits (pairs count) and a machine that always answers, runs of the slow check per submission stay below 1. Under load a batch with no answer runs each member alone (ADR 0050), so it is not checked there. |

- **It notices**: four tests break a guarantee on purpose (a failed batch's output to every member, load sent back as
  the builder's failure, no `recover` after the restart, no sweep) and expect the named invariant and the seed. By hand:
  with the gate's batch guard removed from `verification.ts` and a failed batch's rows ended as each member's own, seed 52
  failed `one-member-per-send-back` on the first such batch.
- **Running it**: on its own, never inside `pnpm test`: `vitest.config.ts` leaves the file out unless it is named
  (`pnpm vitest run test/gates/gate-batch-soak.test.ts`). It keeps git busy for a minute, which slowed the files beside it
  (as the M2 soak did) and would slow the gate's own check run (`pnpm test:check`) that every agent's work waits on. CI's
  unit test job runs it as its own step after `pnpm test`, on Windows, macOS and Linux, with `--silent=false` so each
  seed's summary line and time are in the log. It runs seeds 48 and 18 at once (between them: few and many culprits, the
  run-count invariant, pairs, a conflict, load, messages, stops and an edit in the middle of batches, main moving, culprits
  that fix, give up or keep working; each restarts in the middle of a batch, which the test asserts) and the four sabotage
  tests. Each test fails past 110 s (`BUDGET_MS`), and a seed's own deadline (100 s) comes first and names who was still
  busy. Measured 2026-12-11: 59-70 s for the file pinned to 4 logical CPUs on a Windows developer machine (a stand-in for
  the 4-vCPU Windows runner; 7 runs, all green), seeds 31-44 s each; 18-20 s in a Linux container (`node:24-bookworm`,
  `--cpus 4`, fresh install). macOS was not measured; CI's step prints it. Most of the time is git (each own run
  takes 2-3 worktree fingerprints, each batch member about 10 git commands to stack). Seeds asked for by hand get 300 s.
- **Quick answers**: half the messages (drawn apart from the plan) are answered at once, an edit left uncommitted, while
  the batch the agent was in is still stopping; a stopped check takes 50-250 ms to end, as a killed command does. Seed 48
  submits inside that window every run (`submits while a cancelled run ends` in its line): without the fix in
  `ChecksService.run` it fails `everyone-settles` with `checks-missing`. The restart comes while the group still holds
  two members, whatever else is under way (a submit whose gate has not run anything yet included).
  `GATE_BATCH_SEEDS=n` runs seeds 1..n, `GATE_BATCH_SEED=7,9` replays those, `GATE_BATCH_LOG=<file>` appends a summary
  line per seed (`GATE_BATCH_LOG_EVENTS=1`: every event).
- **What it found** (2026-12-11, 96 seeds): a member that submits again right after a person's message, before its batch
  has stopped, ended `checks-missing` ("Checks are already running"); fixed in `ChecksService.run`, regression test in
  `gate-batch.test.ts`. One culprit in a young project can turn batching off (the planner counts it twice), so a few
  seeds with 10 % culprits cost more than a run per submission (seed 63); filed as a card. A restart in the moment
  between a submit and its gate's first state loses that gate (the work stays "ready for review" unchecked; seeds 6 and
  33 under load); fixed (2026-12-12): the gate says `checking` as it takes the submit, so `recover()` finds it, and the
  soak's restart no longer waits for that moment to pass (seeds 1-12, 6 and 33 green). With about 40 seeds at once on
  32 CPUs, stacking one member takes seconds and some seeds pass the 240 s limit: run more seeds a few at a time.

## E2E (Playwright for Electron, `apps/desktop/e2e/`)

`pnpm --filter @oide/desktop e2e` builds, then runs the built app with a temp `OIDE_USER_DATA`. CI runs the specs in four parts
([packaging](packaging.md#ci-and-release-workflows)); from `apps/desktop`, `pnpm exec playwright test --shard=1/4` is the first.

**Run one spec by its path, never by a bare name.** From `apps/desktop`, `pnpm exec playwright test
e2e/files-search.spec.ts` runs that file only (4 tests, 37 s). `playwright test files-search` does not: Playwright
reads a bare filter as a regex on each spec's full path, and an oIDE worktree folder is named after its card
(`…\e2e-files-search-ctrl-k-finds-a-file-by\…`), so the filter matched every spec and ran all 88 tests (14.3 min).
Vitest's name filter is a substring of the path, with the same trap. The launch prompt's "a single test file" line
(`gateChecksContract`, [verification](verification.md)) and the board planner's acceptance-criteria rule
(`boardPlanBrief`, [kanban boards](kanban-boards.md)) both say to pass the path; so does CLAUDE.md. Card c_1l4lwpdlty.
`launchApp(env)` takes extra env: `OIDE_CLAUDE_PATH` (CLI override; `FAKE_CLAUDE` is
`tools/fake-claude/bin/fake-claude.cmd` on Windows, `.mjs` elsewhere) and `OIDE_E2E_TRUST=trust|untrusted`
(answers the first-open trust dialog; honoured only by unpackaged builds). `OIDE_E2E_STT=<text>` (unpackaged builds
only) makes every utterance with speech transcribe to that text with no speech model, for a voice e2e that plays a
WAV fixture through the microphone path ([orchestrator](orchestrator.md#end-to-end-create-a-design-for-this-brief));
the web server reads it too, from a source checkout on loopback only ([web mode](web-mode.md#end-to-end-tests)).
`OIDE_E2E_RENEW_AT=<tokens>` (unpackaged builds only) renews the orchestrator's session after every turn above that size.
`OIDE_E2E_SETUP` (unpackaged builds, and a server from a source checkout on loopback) says how [first-run setup](setup.md) starts.
`launchApp` and `launchWebApp` set `left`: main marks it as left and hides its tab, so a fresh profile opens on Agents with nothing added to the status bar or a phone's bottom bar. `''` is a real
first start, which opens setup and holds the privacy question back (`setup.spec.ts`). A step (`voice`) opens every window on it,
through `app.info` › `openSetup` (`setup-voice.spec.ts`). `setup-walkthrough.spec.ts` is [the walkthrough](setup.md#the-walkthrough) of all of it, with pictures. `forgetSetup(userData)` turns a closed profile into one from before setup existed.
`launchApp` also sets `OIDE_E2E_TIPS=off` (unpackaged builds only): main marks every one-time teaching
tip seen before the window opens, so a tip never covers what a test looks for (a tip is a non-modal
`role="dialog"` and would match a bare `getByRole('dialog')`). `tips.spec.ts` opts back in with
`OIDE_E2E_TIPS: ''`: the Settings tip on a profile from before setup existed (shown once, saved, gone after a reload), then
the command bar tip after the pause between tips, and the Spawn dock tab tip (shown on the first
Minimize, closed by restoring the draft, not shown again).
Unit tests do the same: the renderer's fixture settings (`lib/mock/fixtures.ts`) start with every tip
seen, so a tip never appears in a test about something else (and never sends a `settings.update` its
mock bridge does not expect). `OnceTip.test.tsx` opts back in; the browser mock bridge clears the list.
`launchApp` also sets `OIDE_E2E_CPU_LOAD=0` (unpackaged builds only, `main/services/index.ts`): the CPU load
the checks' capacity check reads ([verification](verification.md#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm)),
so a gate check run never sits in "waiting for the machine" on a busy CI runner (a 3-core macOS runner held
`verification-gate.spec.ts` in `checking` past its 90 s timeout). The wait itself is covered by `checks.test.ts`.

The windows stay off the desktop: `launchApp` sets `OIDE_E2E_HIDDEN=1` (unpackaged builds only), so a run
never pops up windows, takes focus, flashes the taskbar or shows desktop notifications while you work.
Electron has no true headless mode; `apps/desktop/src/main/hidden-windows.ts` creates the windows hidden and
out of the taskbar, turns `show`/`focus`/`restore`/`maximize`/`flashFrame` into no-ops on them, and adds
Chromium switches (no background throttling, no occlusion tracking) so a hidden window keeps rendering and
Playwright can drive it (`document.visibilityState` stays `visible`). `OIDE_E2E_HEADED=1 pnpm e2e` shows the
windows again, for watching or debugging a test. On Linux without a display see
[below](#linux-server-without-a-display); CI runs under `xvfb-run`.

### Linux server without a display

With no `DISPLAY` or `WAYLAND_DISPLAY`, `launchApp` starts Electron with `--ozone-platform=headless`, Chromium's own
headless display, so e2e specs and `page.screenshot()` work over SSH and for agents on a server **without Xvfb**.
That display has no mouse, so `launchApp` also tells Chromium that there is one (`--blink-settings`, hover and a fine pointer):
else `(hover: hover)` is false and no `hover:` style or CSS tooltip shows.
To look at your work, from `apps/desktop`: `pnpm run build:web`, then a spec by its path (`pnpm exec playwright test
e2e/smoke.spec.ts` writes `test-results/wall-frame.png`), or a spec of your own that calls `launchApp()` and
`page.screenshot({ path })`; read the PNG. Save it inside the worktree (`apps/desktop/test-results/` is git-ignored),
never in `/tmp`: oIDE shows the person only images inside the agent's working folder. `launchWebApp()` does the same for web mode in the machine's own Chrome.

Xvfb is needed only for `OIDE_E2E_HEADED=1`, for `pnpm dev`, and to run exactly as CI does (`xvfb-run -a pnpm exec
playwright test <path>`). On Ubuntu 24.04 (needs root; the emoji font is the one the Docker image has too):
`sudo apt-get update && sudo apt-get install -y --no-install-recommends xvfb xauth fonts-noto-color-emoji`.
A minimal server may also lack Electron's own libraries: `ldd node_modules/electron/dist/electron | grep "not found"`
(from the repo root) lists them. Ubuntu 24.04 blocks Chromium's sandbox for unpackaged binaries, so `launchApp` passes
`--no-sandbox` on Linux. With no keyring the app shows its "Secure storage is not available" notice: expected. It is one of the
three toasts that fit, and comes half a second after the window has loaded, whatever else happens then. A spec that looks for
toasts leaves room for it (`line.spec.ts` starts its third agent only after it has seen the toasts of the first two).

**One app per spec file, so UI state carries over.** A spec launches the app once (`beforeAll`), and its
tests share it; a retry runs in a fresh app. A state the app keeps while it runs (the Layers panel stays
open across design viewers, `useArtifactFeedback` `layersOpen`) is left by one test for the next, so a test
must not click a toggle blindly: it would close what the last test opened, fail on the first attempt and
pass on the retry. Bring the toggle to the state you need by its `aria-pressed` (`openLayers(viewer)` in
`artifacts.spec.ts`: click only while it is not pressed, then expect it pressed). A test must also pass when
run alone (`-g`), since a retry is.

**Start a shortcut from a known state, never a click at fixed coordinates.** What sits at a point depends on
the screen and on which empty state is showing (the Wall's "Start a project" or "No agents yet" buttons fill
the middle of a 1440x900 window), so a click "to focus the page" can open Spawn or a dialog first. Wait until
the app is ready, expect no open dialog (a modal keymap scope swallows Ctrl+K), dismiss toasts and blur to
the body (`knownState(page)` in `files-search.spec.ts`). Command bar result sections are `role="group"`
named by their heading: find a result as `bar.getByRole('group', { name: 'Files', exact: true }).getByRole('option', …)`,
not by loose "Files" text. To run one spec, pass its path (`npx playwright test e2e/files-search.spec.ts`):
a bare filter like `files-search` is matched against the full path, and an oIDE worktree folder named after
the card matches every spec.

- `web-orchestrator.spec.ts` launches no Electron: the built web server and a real browser
  (`e2e/web-app.ts`, [web-mode](web-mode.md#end-to-end-tests)). It needs `pnpm run build:web`, which `pnpm e2e` and CI run.
- `web-watcher.spec.ts` ([web-mode](web-mode.md#end-to-end-tests)): the same setup. The server's
  [file watcher process](reliability.md#the-file-watcher-process) is stopped with SIGSTOP (skipped on Windows; about 30 s, the time a
  freeze takes to count) and killed with SIGKILL, while `/_oide/health` is asked ten times a second and must answer 200 within 2 s.
  Another process then runs under the same server, two edits in the agent's worktree move its tile's diff counts, and quick open finds a new file.
- `phone-controls.spec.ts` ([phone](phone.md#testing-at-phone-size)): also the web server and a real browser, opened with
  `launchWebApp(env, { phone: true })` (390 × 844, touch, mobile). Finger sizes and field text of the shared controls, dialogs
  with the keyboard's room gone, a long press, tooltips after a tap, and the desktop sizes with a mouse at 1280px. The helpers
  for every phone spec are in `e2e/phone.ts`; its screenshots in `test-results/phone/` are gone at the next Playwright run.
- `phone-sheets.spec.ts` ([phone](phone.md#side-panels-are-sheets)): the same setup; the Marketplace's details as a sheet, what
  Close, Esc and the browser's Back do to it and to the history, a turned phone, and the panel at 1280px with a mouse.
- `phone-files.spec.ts` ([screen-files](screen-files.md#on-a-phone)): two projects, by tapping only: New file, Rename with the keyboard
  closed in between, Delete, Discard changes, Back with the tree's place, search and replace, tabs, activity, the terminal.
- `phone-marketplace.spec.ts` ([screen-marketplace](screen-marketplace.md#on-a-phone)): the same setup, with the Marketplace's commands
  answered by the mock library (`mockMarketplace(page)` in `e2e/marketplace-mock.ts`): no registry and no MCP server is needed.
- `phone-orchestrator.spec.ts` ([orchestrator](orchestrator.md#on-a-phone)): the same setup, with Chromium's fake microphone and `OIDE_E2E_STT`.
  The request, question, prompt, countdown and drive are real; only the test of all lines at once pushes a drive and a countdown itself.
- `phone-source-control.spec.ts` ([screen-source-control](screen-source-control.md#on-a-phone)): two projects with an agent's worktree
  each, by tapping only: Review, ···, Pull, a commit of chosen files with the keyboard open, branches, revert, a diverged branch.
- `phone-spawn.spec.ts` ([screen-spawn](screen-spawn.md#on-a-phone)): one project, the fake Claude CLI and the agy and Codex
  replayers, by tapping only: every option for each CLI, context, Minimize and Back, a schedule made and changed, agents started.
- `phone-autopilot.spec.ts` ([screen-autopilot](screen-autopilot.md#on-a-phone)): the line, every stage's sheet, runs and a comparison, by
  tapping only. `autopilot.runs` is answered by the spec (every arrow taken); settings, the board and the agent are real.
- `smoke.spec.ts`: window and web preferences, isolation and CSP, error codes over real IPC, rail
  navigation by `aria-current`, Ctrl+K.
- **Agents opens on the Line.** A spec that needs a tile (its prompt, badges or buttons) calls
  `openTiles(page)` from `e2e/app.ts` once a project is open; the app keeps that view over a reload.
  The Projects sidebar is beside every view and names each agent too, so look for a row inside its column (`region`), not on the page.
- **Focus hides its Inspector in a narrow window** ([screen-focus](screen-focus.md)). A spec that goes from Focus to Review
  calls `reviewAllChanges(page)` from `e2e/app.ts`: it opens the Inspector with its button when it is hidden, then Changes
  and "Review all changes".
- `line.spec.ts`: Agents opens on the Line, two agents ask for the same command and are toasted, one click on "Allow for
  both" lets both submit, a row opens Focus and Back returns to the Line; Tiles is there after a restart.
- `reliability.spec.ts` ([reliability](reliability.md#tests)): the renderer is killed and the agents live on; the utility process
  `oIDE file watcher` (found with `app.getAppMetrics()`) is killed, another starts, and edits still move an agent's diff counts.
- `agents.spec.ts`: `projects.open({ path })` at the IPC level (the native picker can't be driven),
  spawn with fake-claude `--fake-scenario review`, the Wall tile shows the
  `group "Permission: Run npm test"`, clicking "Allow once" leads to `ready-for-review` and the
  "Ready for review" label, `git.diff` lists the file; the `oide-artifact://` protocol serves an
  artifact with the no-network CSP and answers 404 for `..` escapes.
- `gates.spec.ts` (UI-visible part of the gates): M4 Settings › Permissions lists the project's committed
  `.oide/permissions.json` rules; M6 the agent-written doc appears in Artifacts with "Agents using it"
  (writes / reads) and History shows v2 after the user's save; M3 Focus › Changes › "Review all changes"
  lists `committed.txt` and `pending.txt` and offers Merge; M2 six agents across three projects, 3 running
  and 3 queued tiles, without a reload (the supervisor publishes queued summaries for every caller); M5 the
  Marketplace's Installed list shows every built-in (unpackaged builds find them from the repo root).
  Repos live in fixed folders listed in `OIDE_E2E_OPEN_PATHS` (SEC-08 stand-in), and `OIDE_E2E_CONFIRM=accept`
  answers the extra-flags confirmation (SEC-07).
- `artifact-video-export.spec.ts` (ADR 0052, [video-export](video-export.md)): a React design's More actions ›
  Export video… with 15 s, 9:16, a voice (one sample played: `HTMLMediaElement.play` is recorded, so a machine
  with no sound card passes) and Faster; main's folder dialog answers a temp folder. The tile "Video of <title>"
  is on the Wall and its brief (`agents.goal`) names `--voice af_bella --speed 1.1`; the take 1 toast; `<slug>-video/take-1/`
  has an `ftyp` MP4, the storyboard, README, `project/src/content.ts` and the voice WAV. A reply from the tile
  makes `take-2/` with the changed `content.ts` while take 1's files hash the same; the tile shows take 2 with take 1
  under the disclosure, stays on the Wall after the turn, and Archive (asked first) removes it and leaves both takes.
  The failure fixture: the reason in a toast and on the tile, no take and nothing in the folder. The agent is
  fake-claude's `video-export` / `video-export-fail` scenario, named in the goal the test types. A real Remotion render with a Kokoro voice is the
  manual check in [artifacts › Checking a real render](artifacts.md#checking-a-real-render).
- `pdf-reader.spec.ts` ([research](research.md#the-reader-web_read)): the built PDF reader process in Electron, with an attacker's code in it, and in Node.
- `voice-engine.spec.ts` ([voice-out](voice-out.md#tests)): the built voice helper speaks a line with the real Kokoro
  model in an Electron `utilityProcess`. Skipped, before the app starts, unless `OIDE_TTS_MODEL_DIR` holds every file of
  `KOKORO_MODEL`, so ordinary runs download nothing. The release workflow runs it on all three OSes through
  `node tools/voice-check/run.mjs`, where a skip is a failure ([release-pipeline](release-pipeline.md#the-voice-check)).
- `voice-pause.spec.ts` ([voice-out](voice-out.md#tests)): pausing notifications from the bell stops the orchestrator's
  voice at once and Resume brings it back, with the real Kokoro model. Skipped without `OIDE_TTS_MODEL_DIR` too.
- `vault-artifact-agents.spec.ts` ([vault-security-review](vault-security-review.md#research-and-planning-agents-2026-12-31)): a research agent and a board's planning agent, started
  through their dialogs, ask for an SSH key, also while the Vault is locked; the person gets there from the message, the mark on Artifacts and the Vault, and
  the log names each. The planning agent logs in to a local `sshd`; without one its `ssh` finds no server and only that end differs.
- `research.spec.ts` (ADR 0056, [research](research.md) › Tests): Artifacts › Research… with fake-claude's `research`
  scenario: the record opens on its research conversation, then shows its Summary, `sources.md` in Files and
  "Research record · v2", and the grid's Research tab lists it with its badge; both boards of the project keep their
  version and cards (`artifacts.get`), also after a follow-up that adds a line under Next steps (v3); Plan cards… has the
  record as its context chip and the research goal, and Start planning opens the board on the planning conversation.
  With `research-question`: the strip's "has a question", Answer focuses the question form with the panel open (nothing
  picked) and opens a hidden panel on it, the answer lets the turn go on.
- `autopilot-triage.spec.ts` (ADR 0057, [autopilot](autopilot.md) › Triage before dispatch): with Autopilot on and
  `agents.autopilot.triage` on, the person moves two cards from Proposed into Approved (Alt+→). The board line says
  "Triaging 2 approved cards…" and both tiles say Triaging; after the 30 s coalescing one triage agent
  ("Triage: 2 approved cards", fake-claude's `triage` scenario) runs and Open triage shows it in the Agent panel. The
  person pauses Autopilot from the status bar (the card rows show only while a card is in Approved, and a builder could
  start 10 s after the triage agent ran). Card A, whose wrong path triage fixed with `board_update`: Next, "Approved by
  you" (never "Changed since you approved it"), "Triaged: ready" and What triage changed. Card B: Needs you and the
  agent's note. After Resume a builder starts on A only, its goal the triaged body (not the approved one), and B stays
  in Approved. With the setting off, an approved card starts at once with no triage agent (about 1.1 min in all).

## agy fixtures (`tools/agy-fixtures`)

Antigravity agents ([antigravity](antigravity.md)) are tested only against **real** `agy` recordings, never invented
scenarios:

- `record.mjs` records sessions with the user's own signed-in agy (by hand, it uses their quota) into
  `fixtures/real-<scenario>.jsonl` (`{dir: out \| in \| mcp, msg}`), scrubbed: the scratch repo path, home folder,
  MCP URL and secret become `<CWD>`, `<CWD_FWD>`, `<CWD_URL>`, `<HOME>`, `<MCP_URL>`, `<MCP_SECRET>`; it fails if
  the user name is left. Also `version.txt` and `models.txt`. Recorded on agy 1.5.20: `basic`, `tools`, `deny`,
  `bypass`, `mcp`, `cancel`, `modes`, `badmodel`, `resume`, `system-prompt`, `compact`, and `quota` (agy's
  "⚠ Individual quota reached … Resets in …" notice, recorded while the quota was used up). `AGY_MODEL=<slug>`
  picks the model; `subagent` and `search` are scenarios for when quota is left. `load-subagents` is
  `session/load` of a session an oIDE agent ran (`--scrub <raw> <name>`): three `invoke_subagent` calls and the
  notices. `wake` is assembled by `record.mjs --assemble-wake` from `quota` and `load-subagents` in the order oIDE
  received that agent's turn live (the notices agy sent after the prompt's response, with no prompt open); nothing
  in it is written by hand, but the position of the prompt's response comes from oIDE's stored events, not a raw
  capture. Provisional: replace it with a raw recording of a live wake once quota allows. Not yet covered by a
  recording, so not tested: a Stop during a woken turn (the 2 s quiet window), a permission request that opens a
  woken turn, and a late prompt callback (`promptSeq`).
- `bin/agy-replay.mjs` (`.cmd` shim) stands in for agy: `--version`, `models`, `acp`. It replays one recording,
  driven by the client: recorded client requests are awaited by method (ids mapped), agent messages are sent as
  recorded, permission requests wait for the client's answer, and recorded oIDE MCP tool calls are made for real
  against the server from `session/new`. A client that skips a recorded request (no `set_mode` when the mode is
  already right) makes it jump ahead; an unrecorded request gets `{}`. Pick the recording with
  `--replay-fixture <name>` (through Settings › Antigravity › Extra flags, as the agent env is allow-listed) and log
  the client's lines with `--replay-log <file>`.
- Used by `packages/agent-core/src/acp/*.test.ts`, `supervisor-antigravity.test.ts`,
  `test/integration/antigravity.test.ts` (`startHarness({ agy: true })`; otherwise the harness points `agyPathOverride`
  at a missing path, never the machine's own agy) and `apps/desktop/e2e/antigravity.spec.ts` (`OIDE_AGY_PATH`; every
  other e2e launch sets a missing path).
- Live: `test/conformance/real-agy.test.ts` runs the same flows against the user's signed-in agy, opt-in only:
  `OIDE_REAL_AGY=1 node node_modules/vitest/vitest.mjs run test/conformance/real-agy.test.ts`.

## fake-claude (`tools/fake-claude`)

A scriptable stand-in for the `claude` CLI in `-p --input-format stream-json --output-format stream-json`
mode. Event shapes follow the real 2.1.325 recordings, so the parser, driver, supervisor and MCP loop are
exercised end to end.

- Entry points: `bin/fake-claude.mjs` (run with `node`; `buildLaunch` and `detectCli` do this for any
  `.mjs` CLI path) and `bin/fake-claude.cmd` (Windows shim, used to test `.cmd` quoting).
- Accepts the real flags (`--session-id`, `--resume`, `--model`, `--permission-mode` with the real choices,
  `--mcp-config`, `--permission-prompt-tool`, `--allowedTools`, `--agents`, `--include-partial-messages`,
  `--forward-subagent-text`, …), `--version` and `--help` (prints `fixtures/help-2.1.325.txt`).
- Reads stream-json user messages; answers `interrupt` and `set_permission_mode` control requests. Like the
  real CLI, a live switch to `bypassPermissions` fails (`bypass_not_launched`) unless it was launched in bypass
  or with `--allow-dangerously-skip-permissions`. Scenario `exit-plan` leaves plan mode on its own (as after an
  approved plan) and reports it with `system/status {permissionMode}`.
- **Permission prompts are real:** tools that need permission are sent to the MCP tool named by
  `--permission-prompt-tool`, over the HTTP server in `--mcp-config` (with its headers), so tests run the full
  CLI → MCP server → supervisor → answer loop. `mcp__oide__*` tool calls also go to that server.
- Choosing behaviour: `--fake-scenario a,b,c` (or `FAKE_CLAUDE_SCENARIO`), one scenario per user turn,
  the last repeats. In supervisor tests it is passed through Settings › Extra CLI flags, because the agent
  env is allow-listed.
- **A growing context:** `--fake-context <tokens>[:<characters per token>]` (or `FAKE_CLAUDE_CONTEXT`) makes the reported
  context start there and grow with everything the lead thread took in since the process started; `/compact` starts it over.
  Off by default: every turn then reports the same fixed numbers.

| Scenario | What it emits |
| --- | --- |
| `basic` | thinking, streamed text "Hello from fake-claude. You said: …", `rate_limit_event` (allowed), result. With `--resume <id>` the first reply is "Resumed session <id>." |
| `tools` | TodoWrite, Read, Write + Edit of `fake-output.txt` in cwd (real file changes for diffs), Bash `npm test` (prompted) |
| `script` | What `--fake-script <file>` says for the message: `{ turns: [{ ends or has, calls?: [{ tool, input?, answer? }], say? }], otherwise? }` ([two days in one thread](orchestrator.md#before-and-after-two-days-in-one-thread)) |
| `permission` | Bash `npm test` through the prompt tool; reply depends on allow / deny |
| `mcp-permission-call` | The tool and input of the real CLI's recorded prompt-tool call (`fixtures/real-mcp-permission-calls.jsonl`: Bash `mkdir deny-me-dir`) through the prompt tool; "Ran mkdir deny-me-dir: done" on allow |
| `review` | Write `feature.txt`, Bash `npm test`, `mcp__oide__submit_for_review` over MCP |
| `review-workflow` | As `review`, and also Write `.github/workflows/ci.yml` (a path that always needs a person, ADR 0035; `test/integration/autopilot-line.test.ts`) |
| `subagents` | foreground `Agent` (report as tool_result) and async `Agent` (lead result first, then tagged subagent events, a prompted Bash with the subagent's tool_use id, `task_notification`, a woken lead turn) |
| `rate-limit` | rejected `rate_limit_event` with `resetsAt`, synthetic assistant `error:"rate_limit"`, result 429 |
| `auth` | synthetic `authentication_failed`, result 401 "Not logged in · Please run /login" |
| `crash` | a partial, stderr line, exit code 3 (or `--fake-exit-code n`) |
| `slow` | text deltas 25 ms apart for about 10 s by the clock, at most 400 (for interrupt / pause tests) |
| `replay:<file>` | replays a fixture from `fixtures/` turn by turn (up to each `result`) |
| `commit-work` | Write `committed.txt`, Bash `git commit` (prompted; really commits with `Oide-Agent: <name>` from the system prompt), Write `pending.txt` (left uncommitted), Bash `npm test`, submit_for_review |
| `address-feedback` | Edit `pending.txt` with the first review comment, submit_for_review again |
| `commit-all` | Bash `git add -A && git commit` (prompted, real), then a question |
| `auto-denials` | Four download-and-run Bash commands (`curl … \| sh` and kin), one call each, then a line per step (ran / blocked by the auto mode classifier / denied). In Auto the first three are blocked and the fourth goes to the prompt tool, as recorded (`test/integration/auto-mode-denials.test.ts`) |
| `mcp-tool` | `ToolSearch select:<tool>` then the tool from `[fake-tool:mcp__srv__tool]` with `[fake-args:{…}]` (default: first tool of the first stdio server); "No MCP tool is available." without one. With `[fake-subagent:<type>]` a subagent in the foreground makes the call |
| `artifacts` | `mcp__oide__artifacts_read` of the `{"id":"…"}` in the message (else the first design from `artifacts_list`), then `artifacts_create` of a doc "Notes on <title>" listing its headings |
| `artifact-update` | `mcp__oide__artifacts_read` of the `{"id":"…"}` in the message, then `artifacts_write` of a new version (a design gets an `<h2>`, a doc a list item): an agent-written update of an artifact the user may have open |
| `resolve-conflicts` | Bash `git merge <ref>` (the ref named in oIDE's merge-conflicts message; prompted, real), Write each conflicted file with both sides kept (ours, then theirs), Bash `git commit` of the merge with the trailer, submit_for_review. Picked automatically for any message starting "[Sent by oIDE] Merge conflicts", whatever the list says |
| `fix-checks` | Write `fixed.txt` (with the round from the message), Bash `git commit` with the trailer, submit_for_review. Picked automatically for any message starting "[Sent by oIDE] Checks failed" (the verification gate's check-failure message, ADR 0036) |
| `fix-review` | Write `review-fixed.txt`, Bash `git commit` with the trailer, submit_for_review. Picked automatically for review feedback that carries the gate's note ("[Sent by oIDE] An independent reviewer found problems"), whether it starts "Review feedback on your changes" or, with unmet acceptance criteria, "Acceptance criteria not met"; feedback a person sends follows the list |
| `capture-evidence` | Calls `mcp__oide__capture_page` for every `http://localhost`, `http://127.0.0.1` or `http://[::1]` URL with a port in the message, then submit_for_review with the captures that worked as `evidence` (caption "The <path> page"); says which were refused ([ADR 0041](../../adr/0041-evidence-screenshots-of-the-running-app.md), `e2e/evidence.spec.ts`) |
| `capture-design` | A design's artifact agent: says whether its contract asks for `artifact_capture`, makes the design's `.hero{display:block}` rule two columns with `artifacts_write` `edits`, then calls `mcp__oide__artifact_capture` at width 1280 and 390 and reports each size or refusal ([ADR 0041](../../adr/0041-evidence-screenshots-of-the-running-app.md) amendment 2026-12-08, `e2e/artifact-capture.spec.ts`: the real hidden window renders the new version, and the Agent panel shows both images) |
| `video-export` | A video export agent ([ADR 0052](../../adr/0052-export-a-design-as-a-video-made-by.md)), for an agent whose contract is `videoExportContract` when its brief (which quotes the user's goal) has `[fake-scenario:video-export]`; it then runs every turn of the session, since a reply carries no tag. Without the tag a video agent's turns are ordinary ones, so `test/integration/artifact-video-export.test.ts` can deliver its own takes. First turn: reads the brief (length, frame size, `--voice <id> --speed <s>`), checks `tools/speak.mjs` is in its folder when there is a voice (`Glob`; never runs it: `ok: false` when it is missing), writes `video/storyboard.md`, `video/README.md`, `video/project/src/content.ts`, a 0.2 s 24 kHz WAV in `video/project/public/voice/`, `video/scenes.json` (3 scenes, `intro`, `features`, `closing`, from the same timings as `content.ts`) and `fixtures/video-sample.mp4` (a real 1.6 KB H.264 MP4, made once with `make-video-sample.mjs` in Electron) as `video/out/video.mp4`, then `video_export_finish { ok: true, note: 'First cut' }`. Later turns (`content.ts` is there, so after a restart too): the intro one second shorter and the revision up in `content.ts` and `video/scenes.json` (same ids), the "render" again, `video_export_finish { ok: true, note: 'Shorter intro' }` (`e2e/artifact-video-export.spec.ts`) |
| `video-export-fail` | The same agent (`[fake-scenario:video-export-fail]` in its brief) when it cannot voice the video: `video_export_finish { ok: false, reason: "Couldn't download the voice model: no network." }` on every turn |
| `triage` | A board's triage agent ([ADR 0057](../../adr/0057-autopilot-triages-approved-cards-before-dispatch.md)), picked automatically for every turn of an agent whose contract is `boardTriageContract` (a `[fake-scenario:…]` tag still wins). For each `- card id <id>` line of the round message: `board_read` of the card on the board its contract names; a body with `[fake-triage:fix <from> => <to>]` gets the marker dropped and every `<from>` replaced by `<to>` (`board_update` `update_card`), then `triage_card` `ready`; `[fake-triage:needs_person <note>]` gets `needs_person` with that note; any other card `ready` unchanged. Ends with `<card id>: <verdict> (<what changed>)` per card (`e2e/autopilot-triage.spec.ts`) |
| `research` | A research agent ([ADR 0056](../../adr/0056-research-records-made-by-a-research-agent.md), [research](research.md)), picked by `[fake-scenario:research]` in its question (the brief quotes it) and kept for every turn of an agent whose contract is `researchContract`, since a follow-up carries no tag (another `[fake-scenario:…]` tag still wins). First turn: `artifacts_read` of the record its contract names, then one `artifacts_write` with `files` `doc.md` (Question without the tag, Summary, Findings citing `[S1]`, Options, Recommendation, Impact on the project, Risks, Open questions, Next steps ending `- Plan cards for the first step on a board.`) and `sources.md` (`[S1]`, `[S2]`), then a closing message "Done: the record has the summary…". A later turn: one `artifacts_write` `edits` on `doc.md` adding `- Follow-up: <the message's first line>` under Next steps, "Added a next step to the record (v<n>)." (`e2e/research.spec.ts`) |
| `research-question` | As `research`, but after the read the first turn asks `AskUserQuestion` "Which part of the product should the research cover?" (The desktop app / The whole product) through the prompt tool, in every mode (Plan too, as the real CLI), and goes on with the answer in its Summary once the person answers; the tool result is the CLI's "User has answered your questions: …" |
| `reviewer-until-fixed` | a reviewer (`[fake-reviewer:reviewer-until-fixed]`): `review_diff`, then `submit_verdict` fail with a blocker until `review-fixed.txt` is in its worktree, pass after |
| `reviewer-two-findings` | a reviewer (`[fake-reviewer:reviewer-two-findings]`): like `reviewer-until-fixed`, but fails with two findings (a major one on the first changed line, a blocker on the change as a whole): the gate's [follow-up review](verification.md#starting-a-review) quotes both |
| `reviewer-criteria` | a reviewer (`[fake-reviewer:reviewer-criteria]`): `review_diff`, a `submit_verdict` that answers all but the last acceptance criterion (refused), then one answering each, the last unmet with a note, until `review-fixed.txt` is in its worktree (then all met); `[fake-linger:<ms>]` in its first message keeps it going that long after its verdict |
| any + `/compact` | compacting status, `compact_boundary`, local-command stdout, result `local_command:"compact"` |

A user message containing `[fake-scenario:<name>]` runs that scenario for its turn, whatever the list says
(the soak uses it to script each turn). MCP servers in `--mcp-config` are reached over HTTP (`url`) or, for
`command` entries, started once over stdio (newline-delimited JSON-RPC) and killed when fake-claude exits;
`mcp__srv__db_schema` is mapped back to the server's own `db.schema` like the CLI does. MCP tool errors and
`isError` results become `is_error` tool results. `--fake-record` lines also carry `pid`.

Options (flag or env): `--fake-record <file>` / `FAKE_CLAUDE_RECORD` appends argv, env **key names** (never
values) and stdin lines; `--fake-no-control` / `FAKE_CLAUDE_NO_CONTROL=1` ignores control requests (tests the
fallbacks); `FAKE_CLAUDE_DELAY_MS`, `FAKE_CLAUDE_VERSION`, `FAKE_CLAUDE_HELP`, `FAKE_CLAUDE_WRITE_FILES=0`. `--fake-mcp-timeout <ms>`
drops an HTTP MCP call after that long (`--fake-interrupt-drops`: on an interrupt), as the real CLI does ([cli-integration](cli-integration.md#permission-prompt-tool-contract)).

### Fixtures

`fixtures/real-*.jsonl` are sanitized recordings of the real CLI (see [cli-integration](cli-integration.md)):
`real-basic-multiturn` (partials, Read, set_permission_mode, interrupt, `/compact`), `real-permission-review`
(Write and MCP tools through the prompt tool, submit_for_review), `real-subagent` (routed `simple-task`,
async run, denied Bash), `real-resume`, `real-model-error`, `real-mcp-permission-calls` (what the prompt tool
received and answered), `real-stdin-messages` (what was sent), `real-auto-denied` and `real-auto-denied-repeated`
(+ `-prompt-calls`: Auto-mode classifier blocks and the fallback to the prompt tool, `record.mjs --auto`; see
[cli-integration](cli-integration.md#auto-mode-denials)). The fake's Auto mode follows those two: shell commands run
unless they download a script and run it (blocked with the CLI's text; after three blocks, to the prompt tool);
other tools still go to the prompt tool, since no recording shows them in Auto. To refresh: rerun a handful of small
`--model haiku` sessions in a throwaway repo, strip hook output, connector lists, plugins, user paths and
`credential_expires_at`, and diff against the parser tests.

### agent-core and mcp-server suites

`packages/agent-core`: parser (all real fixtures), args, reducer, SubagentTracker, cli (help parsing, `.cmd`
quoting with `& | % ^ " ( ) !`), driver (turns, interrupt, setMode, fallbacks, crash, resume, env allow-list,
review feedback), supervisor (queue + permission round trip with Always, review, stop/resume/restore,
crash, rate limit, routed subagents with permission attribution, stop subagent, setMode fallback,
pause/compact/remove). `packages/mcp-server`: mcp.json, secret / Host / Origin checks, exact-id answers,
deny on shutdown, submit_for_review, artifacts tools and resources.
