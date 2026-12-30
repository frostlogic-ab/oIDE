# Settings screen

`apps/desktop/src/renderer/src/screens/Settings/`. Design: [../raw/design/Settings.dc.html](../raw/design/Settings.dc.html).
Data: the settings service on [storage.md](storage.md), the IPC contract on [protocol.md](protocol.md),
the frame on [desktop-shell.md](desktop-shell.md).

## Layout

A 230px section list (`aside`, "Search settings" input, section buttons with `aria-current="page"`,
the `.oide/` footer note). **Setup** stands first, above the groups, with how many of its steps are done ("4 of 6"; the count describes the button and is
not part of its name). The others are grouped under three headings ([ADR 0030](../../adr/0030-agent-cli-providers-and-antigravity-over-acp.md)):
**Agent CLIs** (Claude Code, Antigravity, Codex; later Cursor), **Work** (Agents, Techniques, Permissions,
Projects, Artifacts) and **App** (Extensions, Keyboard shortcuts, Appearance, Editor, Privacy, Updates,
Diagnostics). Each group is a `role="group"` named by its heading, and a scrolling main column (padding 22px 32px, content max 760px) built from
the design's `.row` / `.rl` / `.rt` / `.rd` / `.sec` / `.inp` styles (`ui.tsx`: `Row`, `Rd`, `Sec`,
`inp`). In a window too low for the list its column scrolls and the search field stays 34px high (`shrink-0`). The section is the route param: `navigate('settings', { section: 'models' })`; clicking a
section calls `replace('settings', { section })`. Without a section Settings opens on Claude Code. Ids: `first-run` (Setup), `cli`, `models`, `antigravity`, `codex`, `agents`, `tech`, `perms`,
`projects`, `artifacts`, `ext`, `keys`, `look`, `editor`, `notify`, `privacy`, `updates`, `diag`. `notify` is in web mode only (`web: true`; on the desktop its route opens Agents). `models` is a tab of Claude Code
(`parent: 'cli'`): the nav marks Claude Code current for it, and only a search lists it (as "Claude Code ›
Models"). Search filters the list by section label plus the words of its rows (`SECTIONS[].keywords`):
every word of the query must appear, in any order, case-insensitive, with `-` and `_` read as spaces
(`lib/search.ts`, shared with the Wall, board cards and the Marketplace), so "reviewer rounds" finds Agents
and "auto merge" finds Projects. "wizard", "get started" and "onboarding" find Setup; Appearance, which has the teaching tips, no longer answers to "onboarding". Enter opens the first match; a click opens that one. With a search, the
section then lands on the first row (`Row` in `ui.tsx`, marked `data-settings-row`) whose title or
description holds every word (`findSettingsRow`): it opens the collapsed Settings › Projects panel the row
sits in (`data-project-panel`, `useProjectPanels`), scrolls it to the middle (smoothly unless
`prefers-reduced-motion`), focuses it and outlines it in the accent for 1.6 s (`data-found`, a fading
outline, no fade under reduced motion). It looks once a frame for about a second, as the anchor links do,
since a section can draw its rows after a load; no matching row leaves the section at the top. In the dev mock,
`?settings=cli&landing=demo&settingsSearch=main%20push` types the query and presses Enter (billing-api's
panel opens on "And push main").

`settings.loadErrors` (bad JSON or schema errors in the settings document or a project's `.oide/*.json`)
shows as an amber banner at the top of every section, and per project under Projects.

## On a phone

In a window narrower than 700px ([phone](phone.md)) Settings shows one of its two columns at a time (`usePhone()` in `index.tsx`).

- **The list** when the route names no section: full width, with its search, 44px rows for a finger and nothing marked current. The
  route `settings {}` is the list here and Claude Code on the desktop, so a tap on Settings in the rail leads back to the list.
- **One section** when the route names a section, an anchor or an extension: full width, 16px side margins, under a bar with
  Back ("Back to all settings") and the section's name. The bar stands above what scrolls, so an anchor's block is never under it.
  The section's own heading (`H1` in `ui.tsx`) is not shown, and Claude Code › Models is named Claude Code.
- **Back**, the browser's too (`useBackStep`), returns to the list, also from a link that opened the section directly. The list
  stays mounted, so its search is still there, and the focus returns to the section's button. Opening a section moves the focus to its
  name, or to the block or found row it opens on.
- **A field in use is saved on the way out.** Many fields save when they lose the focus, but the browser's Back moves no focus, nor does
  a tap on an iPhone. So when the route leaves the section (`leavesSection`), the field gives up the focus first, and saves.
- **Turned** to a wide window it shows both columns again, with the same mounted section: what is being typed stays. Turned back it
  keeps the section that was showing, also Claude Code when the route named none (the route then names it).

`ui.tsx`, for every section and the Autopilot screen:

- `Row`: the control stands beside the text when the text keeps 180px (a switch does), else below it, and is never wider than the row.
- `InfoTip`: a tap opens the text, a second one or one elsewhere closes it; the hit area is 44px. The text stays inside the window.
- `inp`, `outlineBtn` and `Pills` are 44px high on touch, and pills wrap. The tabs are the kit's `Tabs`: 44px, they scroll or wrap.

### Forms on a phone

A section never scrolls sideways: nobody would look for what is there. With a mouse at 1280px nothing differs.

- **A field with a width of its own** (240px for a key, 282px for flags) takes the whole row: `fullOnPhone` in `ui.tsx`. Its button
  stands below or beside it. `primaryBtn` there is the filled Save button.
- **Model presets**: the preset picked is one block. The three ways to pick models stand below each other, then each agent with its
  name, its model pills and its effort. Add a model has one column.
- **Checks**: name and command have a line each, then the timeout with Move and Remove; the rerun's labels stand above their fields.
- **[Agent branches and worktrees](#agent-branches-and-worktrees)**: a card for each row in place of the table (`LeftoverCard`, picked with
  `usePhone()`), with the size beside the name and the deletes below. Why a row cannot be deleted is written out, not in a tooltip.
- **Paths, commands, rules and environment values** wrap inside their box; a schedule shows its whole goal line and rule.
- **`<main>` is `relative`**, because it holds `sr-only` text ([phone](phone.md#side-panels-are-sheets)); without it the top bar scrolls away.

**The shortcut recorder** (`ComboRecorder.tsx`, for Keyboard shortcuts and Push to talk) needs keys, and a button opens no on-screen
keyboard. On touch it says "Needs a hardware keyboard", and until a key came Cancel or a tap anywhere else leaves it (a scroll does not).
A tablet's keyboard records as ever, and what it recorded stays until Save or Cancel. Reset needs no keyboard. Push to talk also names
[the microphone button](voice-in.md#the-microphone-button).

## Sections and data

| Section | Controls | IPC |
| --- | --- | --- |
| Setup (`first-run`, `SetupSection.tsx`; [setup](setup.md#settings--setup)) | the six steps of first-run setup with done, skipped or not done and Set up / Change, Go on with setup, each project's "N of 5 parts set up" with Go on / Open, and Show unfinished setup in the status bar | `setup.update({ tabShown })` |
| Claude Code (tabs "CLI & accounts" = `cli`, "Models" = `models`) | status card (found and signed in / checking sign-in / sign-in not checked / not signed in / not found / untested version), `path · version`, tested range from `TESTED_CLI_RANGE`, [how to install it](#a-cli-that-is-not-installed) when not found, Check again; Accounts list ([claude-accounts](claude-accounts.md): default first, rename, sign-in state, Default for new agents, Sign in, Remove, + Add account); CLI path; Open Models (the tab); Default mode (Bypass only listed when allowed); Allow Bypass (on by default, [ADR 0031](../../adr/0031-allow-bypass-on-by-default.md); warning when on; turning it off moves a Bypass default back to Auto); Extra CLI flags | `cli.detect` (store), `cli.openSignIn`, `accounts.*`, `settings.update` |
| Claude Code › Models | Default focus (presets + "Custom (last used)" = `custom`), preset pill tabs with "edited", strategy cards (One model / Separate subagent model / Routed by orchestrator), model pills + effort per slot, summary, Reset to default; Model versions per family (pinned: "uses …" via `resolveModel`; Latest: [what the CLI really ran](#latest-names-what-the-cli-ran)); Your models cards (provider, status, "Key stored", env preview), Test connection, Edit, Remove, Add model form | `settings.update` (`models.presets` sent whole, arrays replace; `models.versions.<family>`; `models.defaultPresetId`), `settings.builtIns`, `settings.saveCustomModel`, `settings.testCustomModel`, `settings.deleteCustomModel` |
| Antigravity ([antigravity](antigravity.md)) | status card for `agy` (found and signed in / checking sign-in / sign-in not checked / not signed in / not found / untested version, `path · version`, `TESTED_AGY_RANGE`, [how to install it](#a-cli-that-is-not-installed) when not found), Sign in (a terminal running the user's own `agy`), Check again; CLI path with Browse; Extra CLI flags (oIDE's own flags dropped); Defaults for new Antigravity agents: Model (`agy models`, grouped by family; "Antigravity's default" clears it; a saved model agy no longer lists stays selectable), Default mode, Allow Bypass (turning it off moves a Bypass default back to Auto); How Antigravity agents differ | `providers.detect` (`useAgy` store, `providers.cliChanged`), `providers.openSignIn`, `dialog.pickCli { provider }`, `settings.update({ antigravity })` |
| Codex ([codex](codex.md)) | status card for `codex` (found and signed in / checking sign-in / sign-in not checked / not signed in / not found / untested version, `path · version`, `TESTED_CODEX_RANGE`, the plan type and its usage windows ("30 days: 12% used · resets in …"), a reached limit with its reset, [how to install it](#a-cli-that-is-not-installed) when not found), Sign in (a terminal running the user's own `codex login`), Check again (re-runs `codex login status`); CLI path with Browse; Extra CLI flags (only `--enable`, `--disable`, `--strict-config` and `-c` model tuning); Defaults for new Codex agents: Model (`codex debug models`; "Codex's default" clears it), Default mode, Allow Bypass (off by default); How Codex agents differ | `providers.detect` (`useCodex` store, `providers.cliChanged`), `providers.openSignIn`, `dialog.pickCli { provider }`, `settings.update({ codex })` |
| Agents | Agent CLI for new agents (`spawn.defaultProvider`; Claude Code is used when the chosen CLI is not found), Max running (1–32, one limit for the whole computer: agents on every Claude Code account, Codex and Antigravity count toward it, however many accounts Autopilot or Spawn use; ADR 0024 amendment 2026-12-10), worktree location, Clean up worktrees (`agents.cleanup`: After 7 days, Right away, Never; "After an agent is archived: merged, done or archived by hand", a worktree with uncommitted changes is kept and unmerged commits stay on their branch; [git-worktrees](git-worktrees.md#clean-up-worktrees-every-archived-agent)), fetch interval (0–1440 min, 0 = off), then under **Landing** (anchor `agent-landing`, opened from the Autopilot screen's Landing stage): Fix pull requests on their own (resolve merge conflicts, fix failing CI; both on, see [screen-wall](screen-wall.md)), "Keep waiting branches current with main" (`agents.landing.keepCurrent`, a switch, off by default, local; merges main into waiting branches when clean, see [git-worktrees](git-worktrees.md#keep-waiting-branches-current-gitservicekeepcurrent)), "How work lands" (a pointer only, **Open Projects**: the choice is per project, below; the global "Open pull requests on their own" switch is gone, [ADR 0038 amendment](../../adr/0038-landing-policy.md#amendment-2026-12-02-one-choice-per-project)), "Agents can start agents" (`agentsCanStartAgents`, on; [ADR 0027](../../adr/0027-agents-start-agents.md)), "Tell agents when they change the same files" (`agents.collaboration.overlapNotices`, a switch, on; when two agents of a trusted project start changing the same file, the running one gets one short note mid-turn, at most 3 per agent; [overlap notices](agent-supervisor.md#overlap-notices); and when work that touches a running agent's files lands on its base, it is told once to merge that in now, [landed work](git-worktrees.md#landed-work-reaches-working-agents-landednoticeservice)), "Verify work before review" (`agents.verification`: a switch for the project's checks (`checks`, on), a switch for an independent reviewer (`reviewer`, off; it uses the plan; a note says the "Adversarial review" technique does a similar job inside the builder's own session), a switch "Rerun a failed check once" (`rerunFailedChecks`, on; before failed checks go back, the gate runs them once more and one that passes is Flaky; disabled while checks are off; [flaky checks](verification.md#flaky-checks-one-rerun-before-a-send-back)), a switch "After a fix, rerun only the checks that failed" (`rerunOnlyFailed`, on; when an agent submits again after its checks failed, only the failed checks run and the others show as not run again; the whole list runs when the list, the setup or a lockfile changed or the agent merged main; after a review or a conflict round only what the change since the checks passed affects runs ([delta rounds](verification.md#delta-rounds-after-a-review-send-back-or-a-conflict-round)); off runs the whole list every time; disabled while checks are off; [fix rounds](verification.md#fix-rounds-rerun-only-the-checks-that-failed)), a switch "Review while the checks wait" (`reviewWhileChecking`, off; while the checks wait in the queue or run in a batch, the reviewer starts at once; disabled while checks or the reviewer are off; [the gate's flow](verification.md#flow)), the most send-backs in a row (`maxRounds`, 1-5, default 3), the reviewer model (`reviewerModel`), "Reviewer" (`reviewerCli`: Another CLI (default), The same CLI, Claude Code, Antigravity, Codex, one line each; a CLI that is not found is disabled with the reason; [cross-vendor review](verification.md#cross-vendor-review)), and "Order to try" (`reviewerOrder`: the three CLIs numbered, each with Move up / Move down buttons, "(not found)" beside a missing one; the order Another CLI tries them in, skipping the builder's own; dimmed while Reviewer is not Another CLI); local settings only, no repository file can change them; with no trusted project open, a note under the heading says the steps check nothing yet ("No open project is trusted…" with **Trust a project…**, or "No project is open…"), and each switch's description includes it; [verification](verification.md#the-verification-gate), [ADR 0036](../../adr/0036-verification-gate.md)), "Autopilot" (`agents.autopilot`: Accounts Autopilot uses (`pool` and `pick`: a checkbox per Claude Code account with its usage or "signed out", Codex and Antigravity when found, and How Autopilot picks: Spawn's default, Round robin, Least usage, the last two disabled under two checked members; the last checked member can't be unchecked; the same picker as the readiness panel's Accounts station, `AutopilotPoolPicker`, so a change in one shows in the other at once; [autopilot › Account pool](autopilot.md#account-pool-setting-and-picker-not-wired-yet)), Hold starts at plan usage (`usageCeiling`, 10-100 %, default 80; Claude Code's tightest window, or Codex's when starts are on Codex), Starts per board per day (`startsPerDay`, 1-200, default 20), Hold starts when agents wait for you (`reviewWip`, 1-50, default 5), Keep running slots free for work being verified (`gateReserve`, 0-4 slots, default 1; while work waits for its checks with the reviewer on and Max running 3 or more, Autopilot keeps that many slots free so the reviewer or the fix starts at once; 0 turns it off; [autopilot › The governor](autopilot.md#the-governor-hard-rule-6)), Hold starts while main fails a check (`holdWhileMainFails`, a switch, on; [verification › Not caused by this branch](verification.md#not-caused-by-this-branch-the-base-comparison)), Triage approved cards before an agent starts them (`triage`, a switch, on; the board's triage agent checks each approved card and marks it ready or sends it back, its edits keep the approval and the card shows what it changed; off, approved is enough and the board line never mentions triage; [autopilot › Triage before dispatch](autopilot.md#triage-before-dispatch), ADR 0057), Fix main on its own (`fixMain`, a switch per trusted project, on unless turned off; [autopilot › Fix main on its own](autopilot.md#fix-main-on-its-own)); Per card: Tokens per card (`maxTokens`, in thousands, 100-1,000,000, default 2,000), Working time per card (`maxHours`, 1-72 h, default 3), Budget agents you start by hand too (`budgetHandStarted`, off); global only; [autopilot](autopilot.md), [budget per card](autopilot.md#budget-per-card)), "Schedules" (every schedule on this computer: project, the goal's first line, the rule in words, next run ("waiting: …" while the governor holds it), last run ("Missed …", "Skipped: …", "Started") with a link to its agent, an on/off switch, Run now, Edit (rule, goal, mode; never Bypass) and Delete; a note that schedules run only while oIDE is open and web mode on a server is the always-on way; `schedules.*`, [schedules](schedules.md)), amber and /compact thresholds in %, notifications (needs permission, has a question, ready for review, error) and the App icon badge (settings saved when one switch covered permission and questions keep questions off when it was off) | `settings.update` |
| Orchestrator ([below](#settings--orchestrator)) | On/off; Agent (CLI, model, effort); How it works (Drive / Background, drive speed); Voice mode (On this computer, OpenAI Realtime, Gemini Live, with the key, model and voice of a cloud mode); Listening (push to talk, wake word, microphone, spoken language, speech model, start before I finish talking); Speaking (speak replies, Kokoro voice and pace); Approvals (Bypass all permissions, countdown 3 to 15 s); Events (tell me when agents finish or need me) | `settings.update({ orchestrator })`, `orchestrator.start`, `orchestrator.stop`, `orchestrator.status`, `orchestrator.setRealtimeKey` |
| Techniques | Save techniques for (All projects = global list; a project = its `.oide/techniques.json`), expandable cards (Built in / Yours, edited, on/off), name, description, text, placement, On by default switch (every built-in technique ships off: Adversarial review, Full docs and tests and Quality gates must pass are switched on by the user; settings saved before keep their own choice), Reset to default (built-ins), Delete (own), Add technique, "What a new agent receives" preview | `settings.techniques`, `settings.saveTechnique` (debounced 400 ms, flushed on blur and unmount), `settings.deleteTechnique`, `settings.builtIns` |
| Permissions | Defaults (edit files, shell, network); Rules for (project), Always allowed / Always denied lists with Remove and Add rule; **Paths that always need a person** (`HumanPathsBlock.tsx`, [human-paths](human-paths.md)): the built-ins read-only ("Built in", no remove), your list for all projects (add / remove, checked with `humanPathPatternProblem`: no `!` or `#`, no unclosed `[`), and the selected project's list from its `.oide/config.json` (trusted projects only; read-only with a note otherwise; a failed save rolls back) | `settings.update` (`permissions.defaults`, `permissions.humanPaths`), `settings.projectPermissions`, `settings.saveProjectPermissions`, `settings.humanPaths`, `settings.saveProjectConfig` |
| Projects | one collapsible panel per open project (see [Project panels](#project-panels)): header with name, path, summary chips and Trusted; in the body, its `.oide/` errors; for each trusted project a **Checks** group with the editor ([verification](verification.md), [ADR 0033](../../adr/0033-measured-checks-from-the-projects-checkout-accepted-by-a-person.md)): name, command and timeout per check, and under each row a collapsed **Rerun only the failing test files** (a button with `aria-expanded`; collapsed it shows the rerun command or "not set"; open, two labelled fields, **Rerun command** with `{files}` and **Report file**, checked by the rules of `ProjectCheckRerunFiles` with the reason under them: "Must contain {files}…", "Must stay inside the worktree: no ..", "At most 300 characters"; clearing both removes `rerunFiles`; [verification](verification.md#rerun-only-the-failing-test-files-rerunfiles)), an amber "A flaky test reruns this whole check (about 5 min)." on a row that typically takes over a minute (`checks.forProject` › `typicalMs`) with no rerun set, add, remove, reorder, **suggested checks** from the project's own scripts (at once while it declares none, else on **Suggest from scripts**; [Suggested checks](#suggested-checks)), Save (writes `.oide/checks.json` and accepts it), the "This project's checks changed" banner with the commands and Accept, and under it **Check submitted work together** (`ProjectGateBatch.tsx`, `agents.verification.gateBatch[projectId]`: Auto, the default, Off = 1, Up to 2…10, with a line on what Auto does; [gate batches](verification.md#gate-batches)); untrusted projects show "Trust this project to set checks and landing." under the header and no checks or landing controls (Branches and worktrees stays, it needs no trust); for each trusted project a **Landing** group with **How work lands** (`ProjectLanding.tsx`, `agents.landing.mode[projectId]`, [verification](verification.md#how-work-lands-one-choice-per-project)): three radio options, each with one line saying exactly what oIDE does: **Manual** (default; nothing lands without a click), **Pull request** (opens or updates the pull request once Verified; before it is chosen too, an amber line with this project's own reason when none can be opened, from `git.prAvailable` with the project id through `stores/prAvailability.ts`, asked again when the window gets the focus back: no git remote, or gh missing or signed out. Without a remote (`missing: 'remote'` in the answer) both ways forward stand under it: `git remote add origin <url>` with **Copy**, or Merge into main with And push main turned off, since choosing Merge into main turns it on and with it on landing holds without a remote. Once chosen the reason starts with "Idle:", and "Idle: the verification gate is off…" shows while the gate is off), **Merge into main** (no pull request; merges once the checks pass on main merged in, and pushes; disabled with "Declare checks first: oIDE merges only after they pass." while the project declares no checks; main confirms natively the first time); under Merge into main, **And push main** (`agents.landing.localMerge[projectId].push`, on when chosen; confirmed every time it goes on later), **Check up to N Verified changes together** (`agents.landing.batch[projectId]`, 1 to 10, default 4, 1 is one at a time; [batches](verification.md#landing-batches)) and why the queue holds, or, while the declared checks are not accepted on this computer (never, or the list changed), an amber "Nothing lands yet: accept this project's checks" with **Review and accept** (`checks.accept` through `useAcceptChecks`: main's native confirmation lists the commands; accepted, the line goes at once, cancelled, it stays); under Pull request (or under Manual while it is still on from before), **Ask the forge to merge verified pull requests** (`agents.landing.autoMerge[projectId]`, off; the first time on, a native confirmation in main), and while on: the merge method (Squash, Merge commit, Rebase), **Merge even without required checks** (off; confirmed every time it goes on), **Hold while main is red** (`holdWhileMainRed`, on: while the default branch's CI fails oIDE asks GitHub to merge nothing new, [autopilot](autopilot.md#main-stays-green)) and one line per base branch with what oIDE found about its rules ("main has 1 required check: GitHub merges once they pass." / "main has no required checks: GitHub would merge at once. oIDE does not ask." / "GitHub doesn't let oIDE read main's rules on this plan, so oIDE won't ask it to merge." with gh's own message on a details line) with Check again ([ADR 0038](../../adr/0038-landing-policy.md#auto-merge-through-the-forge)); for each trusted project a **Designs** group with **Design rules** (`ProjectDesignRules.tsx`, `.oide/config.json` › `designRules`): the project's default style guide for its designs, a doc artifact or a Markdown file of the project, with Choose…/Change… (the same picker as the Agent panel's, with **No default** and **Write them from the project…**, which has an agent write a repo doc "Design rules" from the project's code and makes it the default, [artifacts › Write them from the project](artifacts.md#write-them-from-the-project)) and Clear; a file outside the project is refused ([artifacts › Design rules](artifacts.md#design-rules)); for every project a **Branches and worktrees** group with **Agent branches and worktrees** (`ProjectLeftovers.tsx`, read only when Show is clicked; see [Agent branches and worktrees](#agent-branches-and-worktrees)) | `projects.trust`, `settings.loadErrors`, `checks.forProject`, `checks.save`, `checks.accept`, `settings.update`, `git.autoMergeGuard`, `git.leftovers`, `git.leftoverSize`, `git.leftoverRemove`, `settings.projectDesignRules`, `settings.saveProjectDesignRules`, `artifacts.designRulesOptions`, `artifacts.writeDesignRules` |
| Artifacts & claude.ai | where artifacts live, import is a copy (not synced), Open in claude.ai; History › Versions kept per artifact (`KeepVersionsSetting`: a number from 5 to 1000, default 50, saved on Enter or blur, and a Keep all switch; a lower number, or turning Keep all off, asks first in a confirm dialog because each artifact's next save deletes its older versions for good, and Cancel leaves the setting as it was; boards keep at most 200; [artifacts › versions](artifacts.md), [ADR 0051](../../adr/0051-artifacts-keep-their-newest-n-versions.md)). Search finds it with `versions`, `history` or `keep` | link to the Artifacts screen; `settings.update({ artifacts: { keepVersions } })`, telemetry `setting_changed { key: 'artifacts.keepVersions' }` |
| Extensions | Marketplace index URL (empty = bundled index only, nothing fetched; an https URL needs a native confirmation in main, declining restores the saved value), then each installed extension's status lines (`ctx.status`: icon, text, detail, progress, actions; overall and per project, [extensions](extensions.md#status-ctx-status)) and `contributes.settings` fields | `settings.update({ marketplace: { indexUrl } })`, `extensions.settings`, `extensions.setSetting`, `extensions.statuses`, `extensions.runStatusAction` |
| Keyboard shortcuts | every action with its keys; Change records the next combo (Esc cancels; plain Tab is not recorded and moves on to Save / Cancel, where Esc still cancels, Shift+Tab stays recordable because `agent.cycleMode` uses it; a visible hint "Press the new keys · Tab to move on · Esc to cancel"; after Save, Cancel or Esc focus returns to that action's Change button), a combo another action uses shows a warning and Save takes it from there; Reset per action and Reset all (`KeysSection.tsx`) | `settings.update { keybindings: { <action>: [combo] \| null } }` |
| Appearance | accent radiogroup (four `ACCENT_OPTIONS` swatches, arrow keys); Sidebar widths: how many sidebars have a custom width and Reset sidebar widths (see [design-system](design-system.md)); Teaching tips: how many of the one-time tips were seen and Show tips again (disabled when none are), with a toast "Tips will show again as you use oIDE" ([design-system › Teaching tips](design-system.md#teaching-tips)) | `settings.update({ ui: { accent } })`; the settings store applies it. Reset: `settings.update({ ui: { panelWidths: null } })`. Show tips again: `settings.update({ ui: { tipsSeen: [] } })`, telemetry `tips_reset` |
| Editor | Auto save (on by default): an edited file in Files is written a moment after you stop typing and before its tab closes, so Ctrl/Cmd+S is not needed; off, only Ctrl/Cmd+S or Save writes it (see [Files](screen-files.md)) | `settings.update({ editor: { autoSave } })`, telemetry `setting_changed { key: 'editor.autoSave' }` |
| Notifications (web mode only) | This device on or off with its name, or what is missing (HTTPS, a refused permission, the home screen on an iPhone); Vault alerts for this device; Devices: name, turned on, last sent, Send a test, Remove ([web mode › Notifications](web-mode.md#notifications)) | `push.status`, `push.subscribe`, `push.remove`, `push.setVaultAlerts`, `push.test` |
| Privacy | Share anonymous usage analytics and Send crash and error reports (opt-in, off by default, disabled with the reason when telemetry is unavailable; changing one also answers the first-run question; the copy says that with usage analytics off, bare screen views with a per-run id are still sent to count open copies), See what's sent (the catalogue, in the app); Package versions › Show newer npm versions (on by default: an open package.json asks the public npm registry for each dependency's latest version, package names only; see [Files › Dependency versions](screen-files.md#dependency-versions)); Artifact previews › Sites artifact previews may load from (hosts added with Always allow in a preview's "Allow this site?" bar, each with Remove; [ADR 0032](../../adr/0032-artifact-previews-ask-before-loading-from-a-site.md)); Save crash reports on this computer (local only, off deletes them). See [telemetry](telemetry.md). `ui.telemetry` stays deprecated and unread | `settings.update({ privacy: { usageAnalytics \| errorReports, consentAnswered: true } })`, `telemetry.status`, `settings.update({ editor: { npmVersions } })`, `settings.update({ ui: { crashReports } })`, `settings.update({ artifacts: { allowedHosts } })` |
| Updates (M7) | Current version and state line (a downloaded update "installs when you close oIDE" while that is on), Channel (Stable / Beta), Check automatically, Download automatically and Install when oIDE closes (both on by default, [ADR 0018](../../adr/0018-updates-download-and-install-on-quit-by-default.md)), Check now with "Last checked …", an available-update card (notes, Download, progress bar, Restart to update with an inline confirm that running agents stop), Open release page when the build cannot install itself, the disabled reason otherwise | `updates.status`, `updates.check`, `updates.download`, `updates.install({ consent: true, from: 'settings' })`, `updates.changed` event, `settings.update({ updates: { channel / checkAutomatically / downloadAutomatically / installOnQuit } })` |
| Diagnostics | Checks (Shell PATH, CLI, git ≥ 2.38, gh, node, keychain, database, MCP port, logs), Copy report, Check again; Folders waiting to be removed (only when there are some: worktrees a program held open, with tries, last holders, Show holders, Retry now); Open logs folder | `app.diagnostics`, `app.pendingCleanups`, `app.retryCleanup`, `app.cleanupHolders`, `app.openLogsFolder` ([reliability](reliability.md#windows)) |

**Opening on a block.** The route `settings { section, anchor?, projectId? }` scrolls to and focuses one
block once it is drawn, then drops the anchor; a dialog that opened meanwhile keeps the focus (Autopilot readiness' actions, [autopilot › Setup](autopilot.md#setup-readiness)):
`project-<id>`, `project-setup-<id>` (the [setup list](#project-setup-list), also when it was hidden), `checks-<id>`, `setup-<id>` (Setup command), `landing-<id>` (How work lands), `keep-both-<id>`, `leftovers-<id>` (Projects, each opens its project's panel), `verify`, `autopilot`, `agent-landing`, `max-running` (the Max running row, opened from [queued agents](screen-wall.md#the-line)), `usage-ceiling`, `starts-per-day`, `review-wip`, `gate-reserve` (the rows of Autopilot's limits, opened from [the board's Autopilot line](autopilot.md#ui)) (Agents),
`human-paths` (Permissions, with `projectId` picking the project in "Rules for"). `settingsAnchorId` in
`stores/router.ts` makes the DOM ids.

<a id="the-way-back"></a>**The way back.** The route's optional `from` says where the person came from: `'setup'`, or a board as
`{ boardId }` (`openProjectSettings(projectId, block, from)`). The head of Projects then shows **Go on with setup**, which opens setup's
Ready page (`goOnWithSetup`), or **Back to the board** (`backToBoard`: a step Back when the board is the step before, else it opens the
board). `from` stays when the anchor is dropped, and goes when another section opens or, on a phone, with Back to the list. While it is
there the head sticks to the top, since a link opens on a block further down; `scroll-pt` keeps that block below it.
A project added [in the New project dialog](new-project.md#after-it-is-added) during setup passes `'setup'`. A board passes itself from its
[readiness panel](autopilot.md#setup-readiness), "Trust this project…" and its landing hold's links.

## Project panels

![Settings › Projects: oide and docs-site collapsed, billing-api expanded with its Checks, Landing and Branches and worktrees groups](img/settings-projects.png)

`ProjectPanels.tsx`. Each open project is a bordered panel (card fill, 10px radius, 12px between panels), so no
setting looks like it belongs to the neighbouring project.

- **Header**, always shown: a chevron and the project name (bold) with its path (mono, muted, truncated; the
  full path in the shared tooltip) in one real `<button>` (`aria-expanded`, `aria-controls` the body; Enter or
  Space toggles it and focus stays on it), then **summary chips** and the Trusted checkbox. Chips: the number
  of checks ("3 checks", "No checks"), the How work lands choice ("Manual", "Pull request", "Pull request ·
  auto-merge", "Merge into main", or "Manual · auto-merge on" for a forge switch still on from before; `landingLabel`)
  and amber warnings ("Can't read a settings file", "Can't read checks", "Checks to accept", "checks.json has
  errors", "Can't read branch rules", "Landing on hold"). Clicking a chip opens the panel and scrolls to and
  focuses its block. With unsaved edits of the checks or the setup command the header shows **Unsaved changes** and the panel will not
  close (a toast says to save or discard first); Collapse all leaves it open too.
  Turning **Trusted** on shows the native trust question of a first open ([security](security.md#workspace-trust)); the box
  is ticked only after "Trust project", and "Not now" leaves it off with no toast. Turning it off asks nothing. Both go
  through `useSetTrust` (`lib/useSetTrust.ts`), the hook for every trust control in the window.
- **Body**, collapsed by default: groups **Checks** (the editor, then Check submitted work together), **Setup command** ([below](#setup-command)), **Autopilot** (trusted projects only: **Model Autopilot's agents start
  with**, `agents.autopilot.models[projectId]`, `ProjectAutopilotModels.tsx`, also on the Autopilot screen's Build stage. Claude
  Code: Project's default with the preset's name, each preset, or One model with model and effort; Codex and Antigravity: From
  Settings or a listed model, shown when the CLI is found or a model is saved. A deleted preset or model, or one the CLI no
  longer lists, stays visible and says so; [the model a start uses](autopilot.md#the-model-a-start-uses). **Extensions Autopilot's agents may use**,
  `agents.autopilot.extensions[projectId]`, `ProjectAutopilotExtensions.tsx`, on the Build stage too: Every extension on for this
  project, or Only these, with a checkbox and risk label per extension that is on for the project and gives agents tools;
  it starts with all of them ticked. A listed one that is off, not installed or without tools stays with its reason and
  Remove; with none left the row says the agents get no extension tools;
  [the extensions a start may use](autopilot.md#the-extensions-a-start-may-use)), **Landing** (How work lands, with forge auto-merge or And
  push main under the option they belong to; Resolve conflicts where both sides only added lines: `agents.landing.keepBoth[projectId]`,
  on by default, [git-worktrees](git-worktrees.md)) and **Branches and worktrees** (**Keep up to N ready worktrees**:
  `agents.worktrees.pool[projectId]`, 0 to 8, 2 by default, trusted projects only, `ProjectReadyWorktrees.tsx`, with a
  line on when a merged agent's worktree is ready under the current Clean up worktrees choice and a live one,
  "2 worktrees ready" or "Preparing a worktree…",
  [warm worktrees](git-worktrees.md#warm-worktrees); an untrusted project keeps
  the keep-both switch here, since main does not gate it on trust). Long descriptions are one line, with the full text
  behind an info button (`InfoTip` in `ui.tsx`, the shared `Tooltip`, keyboard-reachable). Settings that
  depend on a switch (Merge method, Merge even without required checks, Hold while main is red, And push
  main) are indented under it and hidden while it is off. The body stays mounted while hidden, so collapsing
  never drops the editor's drafts and the chips stay current.
- <a id="project-setup-list"></a>**Setup list** (`ProjectSetupList.tsx`), on top of the body: "Set up <project>", how many of the five parts are done, and
  Trust, Dependencies, Checks, How work lands and Board, each with its state and the button that does it. With all five done it says
  "<project> is ready for Autopilot". The parts and their rules: [setup › A project's setup list](setup.md#a-projects-setup-list). It is drawn
  only while the panel is open, because it reads the project's boards. **Hide** puts it away for the project, on this computer
  (localStorage `oide.settings.projectSetupHidden`); a link to the `project-setup` anchor shows it again.
- <a id="suggested-checks"></a>**Suggested checks** (`ProjectChecksEditor.tsx`, `suggestChecks` in `Review/checks.ts`, from `scripts.list`): typecheck, lint, test
  and build scripts found at the project's root. While a trusted project declares no checks they show without a click under
  "oIDE found these in your project", each with its name, full command and **Add**, plus **Add all**. Adding only fills the
  editor: nothing is written, accepted or run until Save checks and main's native dialog, which lists every command. One already
  in the list (same name or command) is not suggested. With no such script the box says so and shows one example
  (`EXAMPLE_CHECK`: Tests, `npm test`). A project that has checks, or a `checks.json` with errors, gets the same list from
  **Suggest from scripts** instead. **Add all N…** in the setup list saves and accepts them at once. When a list lands on disk while the
  editor has unsaved edits, the edits stay and the new checks join them, so Save checks drops none. An untrusted project suggests nothing and says to trust it first. Add and Add all send
  `checks_suggestion_added` ([telemetry](telemetry.md)).
- <a id="setup-command"></a>**Setup command** (`ProjectSetupCommandField.tsx`): what oIDE runs once in each new worktree, for example
  `npm install`, saved as `setup` in the project's `.oide/config.json`; every other key of the file stays as it is. It reads
  `checks.forProject` › `setup`. Without a command it names the lockfile install oIDE runs instead, with **Use this command**,
  which only fills the field; with no lockfile, or the lockfile install turned off, it says that new worktrees start without
  dependencies. Save (or Enter) calls `settings.saveProjectSetup`: main shows the whole command in a native dialog first, and
  cancelling writes nothing and keeps the text ([security](security.md#setup-command)). **Clear** removes the key without a
  question. A command with several lines, written by hand, is shown but changed in the file. An untrusted project shows why
  instead of a field. The readiness panel's Checks station and the Autopilot screen's Setup stage open it (`setup` anchor).
  Telemetry `project_setup_saved` ([telemetry](telemetry.md)).
- **Opens expanded** when it is the only project, or when Settings is opened on one of its blocks
  (`project`, `project-setup`, `checks`, `setup`, `landing`, `keep-both`, `leftovers` anchors); Settings waits for the panel to open before it scrolls (it skips blocks inside `[hidden]`).
- **Links from other screens** go through `openProjectSettings(projectId, block)` (`lib/projectSettings.ts`), so they open on the
  project they are about. A link about trust opens `project`, the panel with **Trusted** in its header: "Trust this project…" on a
  board, in Review › Verification and on the Autopilot screen, and the untrusted note of Review's checks. A link about checks
  opens `checks` ("Declare checks…", "Review and accept checks"). An untrusted project has no `checks` or `landing` block. The
  native trust question ([security](security.md#workspace-trust)) names Settings › Projects as the place to change it later.
- **Remembered**: which panels a person opened or closed is local UI state in localStorage
  (`oide.settings.projectPanels`, `{ [projectId]: boolean }`), not a setting; it survives reopening Settings
  and restarts. Stored settings are unchanged.
- **Many projects** (six or more): a "Filter by name or path" field above the list, with Expand all and
  Collapse all for the projects it shows.
- In the dev mock, `?settings=projects&anchor=checks&project=billing-api` opens billing-api's panel.

## Settings › Orchestrator

`OrchestratorSection.tsx`, under Work, route `settings { section: 'orchestrator' }` (also `ui_open`'s
`UI_SETTINGS_SECTIONS`). Every control saves its own `orchestrator.*` key of `OrchestratorSettings` on change
([orchestrator](orchestrator.md), [ADR 0059](../../adr/0059-an-orchestrator-agent-the-person-talks-to.md)):

- **In web mode** the local Voice mode is "On the server", and a cloud mode's key text names the encrypted file in the server's
  profile and says that everyone who can sign in uses it; over plain HTTP on an address that is not localhost a warning stands above the empty
  key field ([realtime voice](realtime-voice.md#the-key)). Listening says that the microphone's audio goes to
  the oIDE server and is turned into text there, or passed on to the cloud voice's provider, and is not stored; on a page without HTTPS a note says what the microphone needs.
  Wake word says that the audio is streamed to the server all the time while it is on, and Push to talk does not mention other
  apps. Speaking says that the voice model is stored and runs on the server, which sends the audio to the browser. The model
  rows are "Speech model on the server" and "Voice model on the server".
- **Orchestrator** switch (`enabled`): saves, then `orchestrator.start` or `orchestrator.stop`. Under it: "The orchestrator
  does not count toward Max running, but the agents it starts do."
- **Agent:** CLI (Claude Code, Codex, Antigravity; changing it also sets that CLI's default model: Sonnet, or Codex's /
  Antigravity's default), Model (Claude aliases fastest first, or the CLI's listed models; "A faster model answers
  sooner"), Effort (Claude Code only, and the hint says so). A new model or effort applies from the next request; another
  CLI starts a new session once the running turn ends, and the thread stays on screen
  ([orchestrator](orchestrator.md#another-model-effort-or-cli)).
- **How it works:** Drive / Background (`presentation`; the copy says "in the background" or "show me" works per
  request) and Drive speed (slow / normal / fast).
- **Voice mode** (radios): On this computer (default), OpenAI Realtime, Gemini Live. Picking a cloud mode with no key
  stored shows the notice (`realtimeVoiceNotice`: "Your voice and the orchestrator's replies are sent to <provider> while
  you talk. Usage is billed to your key."; [realtime voice](realtime-voice.md)), a masked key field
  and Save key; `voiceMode` is saved only once `orchestrator.setRealtimeKey` has stored the key. A stored key shows
  as dots with **Remove** (`key: null`; removing the key of the mode in use goes back to On this computer). The
  cloud mode's Model and Voice (`realtimeModel`, `realtimeVoice`) are identifier fields; empty uses the provider's
  default. The key never comes back over IPC (`OrchestratorStatus.realtimeKeys` says only whether one is stored).
- **Listening:** Push to talk (the Keyboard shortcuts recorder, `ComboRecorder.tsx`, saved portable as "Mod+Shift+K"; a
  `text-warn` line says when another app holds the shortcut, and when it cannot be used from other apps, until that is fixed; a new
  one is tested as it is saved; [voice in](voice-in.md#from-another-app)), When I tap to talk, send (`tapSend`: When I pause, the
  default, or When I press again; [voice in](voice-in.md#hands-free-dictation)), Pause before sending
  (`tapPauseMs`, local mode with When I pause only: 0.9, 2, 3, 5 or 10 seconds; its description says that a complete sentence can go sooner while
  Start working before I finish talking is on; [voice in](voice-in.md#pause-before-sending)),
  Wake word, Microphone (`enumerateDevices` audio inputs; saves `microphoneId` with its name, `microphoneLabel`; System default
  clears both; one that is away shows as its name with "(not connected)" and the row says which one listens until then, not while
  the list loads or the ids are hidden; [voice in](voice-in.md#which-microphone)), Spoken
  language (`sttLanguage`, local mode, or any mode with When I press again; `STT_LANGUAGES`, English first and the default, no Russian and no automatic
  choice; [voice in](voice-in.md#the-spoken-language)), Speech model (shown when Spoken language is; `STT_MODELS` labels and download sizes), Start working before I finish talking (`startOnPartial`).
- **Speaking:** Speak replies (its description says the status bar bell pauses the voice); in local mode the video export voice picker with its samples and pace (`voice`).
- **Approvals** (anchor `orchestrator-approvals`, opened by the panel's "Bypass on"): Bypass all permissions
  (`bypassApprovals`, off by default; [orchestrator](orchestrator.md#bypass-all-permissions)), with a `text-warn` warning in its
  description while it is on: what can influence it, and what still waits for the person. Countdown, whole seconds 3 to 15 (`ORCHESTRATOR_CONFIRM_SECONDS`), saved on blur or Enter; anything
  else shows "Choose 3 to 15 seconds." and is not saved. While bypass is on it is disabled and says why; its number is kept.
- **Events:** Tell me when agents finish or need me (`announceEvents`), and What it is told at once (`announceScope`): What
  matters now (the default) or Everything; disabled, with the reason, while the first is off
  ([orchestrator](orchestrator.md#told-now-or-kept)).

**Parts another screen can draw** (setup's Voice step), each in a file of its own beside `OrchestratorSection.tsx`, which draws them too:

| File | What it gives |
| --- | --- |
| `useOrchestratorSwitch.ts` | The on/off switch (`switchOrchestrator` outside a component): saves `enabled`, with other `orchestrator.*` keys in the same save when given, then starts or stops. Returns `{ ok: true }`, or what failed: `start` / `stop` with the `reason` for the caller to show (Settings: a toast), or `save` (already a toast; nothing was started). A CLI that fails after the start was accepted shows in the orchestrator's status (`error`), not here. |
| `VoiceMode.tsx` | `VoiceModeRadios`, and `useVoiceMode(saved)`: the mode to show, and the rule that a cloud mode is saved only once its key is stored. |
| `CloudVoice.tsx` | A cloud mode's notice, key, model and voice; with `setup` ([first-run setup](setup.md#voice)) only the notice and the key, whose button also switches on. The key goes only to `orchestrator.setRealtimeKey` and leaves the field once it is stored; a failed save keeps it there to try again. |
| `PushToTalkRow.tsx`, `WakeWordRow.tsx` | The two Listening rows. |
| `orchestratorPatch.ts` | `saveOrchestrator`: one `orchestrator.*` patch, a failed save as a toast. |

`useSamplePlayer` (`screens/Artifacts/VoicePicker.tsx`) plays the bundled sample of one voice.

## Agent branches and worktrees

Settings › Projects, per project, collapsed until **Show** (the list asks git, and gh for pull requests, so
it is not read for every project when the section opens); opening Settings on the `leftovers` anchor for the
project shows it at once. In the dev mock, `?settings=projects&anchor=leftovers&project=oide` opens it. One row per local `oide/*` branch and per folder
in oIDE's worktree folders for the project (app-data and sibling roots); a worktree with its branch checked
out is one row. Columns: branch or folder (and "Worktree", "No folder", "Folder missing", "Folder git no
longer knows", or "N uncommitted files" in amber), agent ("On the Agents screen", "Archived", or "No agent"), last
commit (relative, full date on hover), merged ("Merged into main", "Merged (PR #N)" for a squash-merged PR
whose head is the branch tip, or "N commits not merged" in amber), size (each folder measured after the list
shows, one at a time, never following links; "> …" when the walk stopped at 300,000 entries). Oldest first.
[Ready worktrees](git-worktrees.md#warm-worktrees) have no row; the summary line counts them.

Rows that **cannot be deleted here** show why instead of buttons: *Agent on the Agents screen* (any status; remove the
agent instead), *PR #N open* (a link to the PR), *Pushed; PR not checked* (gh missing, signed out or failing
and the branch is on `origin`; an amber line above the table says so), *Checked out elsewhere* (the main
checkout or a worktree outside oIDE's folders), *Worktree locked*.

Under the buttons, one line says what oIDE removes **on its own** (`AUTO_SWEEP_LINE`): worktree folders no agent
uses any more, in its worktree folders, with nothing uncommitted, no open pull request and no lock, at most once an
hour, not while Clean up worktrees is Never; their branches stay. The same sentence ends the info tip. That is the
[automatic orphan sweep](git-worktrees.md#the-automatic-orphan-sweep)
([ADR 0055](../../adr/0055-sweep-orphaned-worktree-folders-automatically.md)); everything below is a person's.

Actions, all a person's click (branches are never deleted on their own):

- **Delete branch** (deletes the folder too, since git can't delete a checked-out branch). A merged, clean
  branch goes on the click; an unmerged one opens a danger dialog naming the commits that will be lost
  (newest 10 with sha and subject, "and N more") with **Delete branch and N commits**. Uncommitted files and
  an archived agent (it can't be resumed afterwards) also ask first.
- **Remove folder** keeps the branch. Asks first for uncommitted files, an archived agent, or a folder git no
  longer knows.
- **Delete merged branches (n)** and **Remove orphan folders (n)** (folders no agent owns; branches stay)
  confirm with the list and skip blocked rows and folders with uncommitted files ("left alone… delete those
  one by one").

Main checks every item again (`git.leftoverRemove` re-reads the list, PRs included): a live agent, an open
PR, a PR it could not check on a pushed branch, an unmerged branch whose tip is not the `confirmSha` the
person saw (new commits since: "Refresh the list and confirm again"), or uncommitted files without
`discardUncommitted` are refused per item, and folders outside oIDE's worktree folders are never deleted. See
[git-worktrees](git-worktrees.md#leftover-agent-branches-and-worktrees). Telemetry: `leftovers_cleaned`.

## Save and validation rules

- Every control saves on change with the smallest deep-merge patch through `useSettings.update`
  (e.g. `{ agents: { maxRunning: 5 } }`); text fields (CLI path, extra flags) save on blur or Enter.
  An empty CLI path sends `{ claude: { cliPath: null } }` (null resets to the default). Errors from
  main (`invalid_input`) become error toasts; the store keeps main's answer as the truth.
- Number fields keep the typed text locally, show the reason next to the row title (`role="alert"`,
  `aria-invalid`, `aria-describedby`) and save only valid values: max running 1–32, fetch 0–1440,
  amber 1–99 and below the /compact level, /compact 2–100 and above amber.
- Custom model form: name, model id and (for Local / Compatible API) an http(s) base URL are required;
  errors show after the first Add. The API key is in component state only until Add: it is cleared
  before the IPC call resolves, the form closes, and the card afterwards shows only "Key stored" and
  `ANTHROPIC_AUTH_TOKEN=•••• from keychain` (or `from the vault`). Editing leaves the key field empty ("leave empty to keep
  it"); a key is sent only when typed.
- **Once the model keys are in [the Vault](vault.md#system-entries)** (`modelKeys.ts`, from `settings.modelKeys`) the form says that a new one goes there too. While the Vault is locked the key field is off, the form says to unlock
  it first, with a button for that, and the card says "Key stored in the locked vault". The rest of the model can be saved.

## The same rows on the Autopilot screen

The rows of Settings › Agents that shape the Autopilot line live in `screens/Settings/autopilotRows.tsx`, one
implementation for both screens: `NumberSetting`, Agent CLI for new agents, Fix pull requests on their own, Keep waiting
branches current, the verification switches, Reviewer (its CLI options, `reviewerCliOptions`) and Order to try
(`movedReviewerOrder`), Send back at most, the Autopilot limits (Accounts Autopilot uses, usage ceiling, starts per
day, review limit, gate reserve, hold while main fails, triage approved cards) and the budget per card. `AgentsSection.tsx` draws them in
place; the [Autopilot screen](screen-autopilot.md#changing-the-line)'s inspector draws the same components, compact
(`CompactRows`: the description behind the title's info tip, the control under the title), for the selected stage.
Labels, ranges and validation messages are therefore the same in both, and both save through `savePatch`, so a change
in one shows in the other at once. Each row takes an optional `onSaved`, which the Autopilot screen uses for its
`autopilot_line_setting_changed` event; Settings sends nothing new. The reviewer CLI radios take their group name from
`useId`, so both screens can draw them at once.

## The CLI status card

`CliStatusCard.tsx` is the one status card of an agent CLI. The Claude Code, Antigravity and Codex sections draw it, and
[setup's Agents step](setup.md#the-agents-step). It reads the CLI's own store (`useCli`, `useAgy`, `useCodex`) through `cliHealth`,
`agyHealth` or `codexHealth`, all in `stores/cli.ts`, which check in this order: missing, not signed in, untested version,
sign-in being checked or not checked, signed in ([claude-accounts](claude-accounts.md)).

- What differs per CLI is one table in the file (`COPY`): titles, tested range, whether Sign in is there for every found
  CLI (Antigravity, Codex) or only for a signed-out one (Claude Code), and when it says that the sign-in is known once
  an agent starts.
- `children` are lines only one CLI has: Codex's usage windows and reached limit, Antigravity's used-up quota.
- `place`: `settings` (default) has the CLI path field below the card. `notice` is for anywhere else: a missing CLI then
  also gets **Set path**, which opens that CLI's section here (`openCliPath` in `components/CliNotReady.tsx`). The card is then neutral
  with only its dot coloured, its title names Claude Code too, Sign in is there until the CLI is signed in, a sign-in nobody confirmed is
  explained, and the tested versions show only for an untested one.
- `accounts`: `AccountsList` drawn inside the card, below the status and outside its live region. Each account has its own Sign in, so
  the card has none.

`AccountsList` takes `startAdding`, which opens the Add account form at once, without focus; Settings does not use it.

## The rows setup suggests

First-run setup suggests settings with their real rows, so a row is written once and saves the same way in both places. Two files hold them:

- `autopilotRows.tsx` (above): Agent CLI for new agents, Ask an independent reviewer, Accounts Autopilot uses, Keep waiting branches
  current, Run the project's checks, Fix pull requests on their own, Triage approved cards.
- `setupRows.tsx`: **Max agents running at once** (`MaxRunningSetting`), **Default focus** (`DefaultFocusSetting`) and **Allow Bypass
  permissions** (`AllowBypassSetting`, its patch from `allowBypassPatch` in `lib/setup/suggestions.ts`; off also moves a Bypass default mode to Auto), which Agents, Claude Code › Models and Claude Code draw.

`OrchestratorAnnounceSwitch` (`OrchestratorSection.tsx`) is one of them too. Each takes two optional props (`SuggestedRowProps`):
`desc` replaces the usual description, the warning in Allow Bypass included, with the person's own reason, and `badge` stands beside
the title ("Suggested: on"). The badge is not part of the control's name; a control described by its row's text is described by the badge
too. Settings passes neither.

Two switches in `setupRows.tsx` are for setup only, and Settings keeps its checkboxes. Each is on when at least one of its settings is on,
and a flip sets all of them:

- `DesktopNotificationsSwitch`, "Notify me when an agent…": needs permission, has a question, ready and error. The app icon badge and
  Do not disturb (`snoozedUntil`) are not part of it.
- `AutoFixPrsSwitch`, "Fix pull requests on their own": merge conflicts and failing CI.

## A CLI that is not installed

When detection does not find a CLI, its [status card](#the-cli-status-card) shows `CliInstallHelp.tsx` before Check again:

- The vendor's own install command with **Copy**: the shell installer on macOS and Linux, the PowerShell one on Windows.
  `oide.platform` decides; in web mode that is the server's platform, and the text says to run it on the server's computer.
- A link to the vendor's page the command is on (`shell.openExternal`; the page must be on main's allow-list,
  `security/external.ts`, which a test checks).
- With a CLI path set, a line says that oIDE looks only there and that clearing it finds a new install.

Commands and pages are one map, `AGENT_CLI_INSTALL` beside `AGENT_PROVIDER_LABELS` (`packages/protocol/src/agent.ts`),
copied from the vendors' pages on 2026-12-27; check them there before changing one. oIDE never runs an installer.
**Check again** runs detection in main again. Each installer's folder is one detection tries after PATH (`knownCliPaths`,
`knownAgyPaths`, `knownCodexPaths` in agent-core `cli.ts`), so a CLI installed meanwhile is found without a restart.
Copy and the link send `cli_install_help_used` ([telemetry](telemetry.md)).

## Deviations from the design

- "Check for update" is "Check again" (re-runs CLI detection): oIDE has no command that updates the CLI.
- The Plan row shows "Signed in": the CLI does not report the plan name (build brief, guess).
- Worktree location is a select (App data folder / Next to the repo), not a free path: the settings
  schema stores `app-data | sibling`.
- Added rows the design lacks but the schema has: fetch interval (Agents), "Always denied" and Add rule
  (Permissions), a project picker for rules, and a Region field instead of Base URL for Bedrock and
  Vertex models.
- The undesigned sections (Projects, Artifacts & claude.ai, Keyboard shortcuts, Appearance) and an
  extra Privacy section use the same row style; the design shows them as "Not designed yet".
- Default section is Claude Code (the canvas preview opened on Models).
- CLI path and Extra CLI flags are Inter 12px, 282px wide: the canvas's `.inp` overrides its `mono`
  class. 12px fields use `inpSm` (`cn(inp, 'text-[12px]')` cannot shrink the text: `cn` does not
  merge classes and Tailwind emits 13px later).
- Techniques open with the first technique expanded, as drawn.
- <a id="latest-names-what-the-cli-ran"></a>Models, a family on Latest: the row names the model an agent's `init` last reported for the bare
  alias, with the CLI version that ran it ("uses claude-opus-5-6 (latest, reported by CLI 2.1.354)"), from
  `CliInfo.latestModels` (`useCli`). Before a report it names no model: "The CLI picks the newest model it knows. oIDE
  shows which one after the first agent runs on it." `latestModelState` (protocol) says `behind` when the id is in
  `KNOWN_MODEL_VERSIONS` but not its newest; then an amber line adds "Claude Code CLI 2.1.325 ran Opus 5.5 for Latest.
  Opus 5.6 is available: update the CLI.", only while the detected CLI version is the one that reported. An id oIDE
  does not know counts as current. Main learns it in `AgentsService.onEvent` (`latestFamilyOf`): Claude Code agents
  whose lead model is a bare alias, not in Plan mode, no custom model; `CliService.noteLatestModel` keeps it
  ([storage](storage.md)). oIDE makes no model call to find out and never updates the CLI.
- Models: the slot rows share a grid so the effort selects (32px / 12px) line up, as in Spawn.

## Confirmations
Removing a custom model, deleting a technique, resetting an edited built-in technique to its default and resetting all shortcuts each open a danger `Dialog`
first, saying what is lost: the model's keychain key, the presets that point at it, and resuming the
sessions that used it. The supervisor refuses to launch or resume an agent whose `customModel` no
longer exists (it never falls back to the Claude plan with the custom model's name), so those presets
fail with a clear error until another model is picked. For a technique it names where the text lives
(global, or the project's `.oide/techniques.json`); for shortcuts, how many custom bindings go back. Reset to default asks first only when the built-in technique has been edited.

## Gaps

- Custom models are offered only in the lead slot (stored as `custom:<id>`; `agents.spawn` maps it to
  `AgentSpec.customModel`). Subagent slots list the model families only: the CLI cannot route
  subagents to another endpoint.
- "Custom (last used)" depends on Spawn writing `models.lastUsedStrategy`.
- `settings.builtIns`, `settings.loadErrors` and `projects.trust` need main handlers; without them the
  screen hides "edited"/Reset and the banner.

## Tests

`OrchestratorSection.test.tsx` (jsdom): each control saves its key, push to talk records and saves a combo and says when it is taken or not usable from other apps, the
microphone list and System default, the chosen microphone under a new id, missing, sharing its name or not listed yet, an out-of-range countdown is refused, Bypass all permissions saves only its key and disables the countdown, the switch starts and stops the service,
a cloud mode without a key shows the key field and switches only after Save key, a stored key switches at once,
Remove deletes the key and goes back to local, and the announce switch on its own.

`OrchestratorParts.test.tsx`: each part above drawn without the Settings screen, with the patch or command it sends; a failed start gives its
reason to the caller; a typed key is not in the page after saving, and a key that could not be stored saves no voice mode.

`KeysSection.test.tsx`: records and saves a rebind, resets it, warns on a conflict and takes the combo from the
other action, Esc cancels, Tab is not recorded (Shift+Tab is), Esc on Save still cancels, focus returns to Change after Save / Cancel / Esc, follows `settings.changed`, moves old browser-storage rebinds into Settings once. By touch: what the recorder says, leaving it by a tap, a hardware keyboard, and Reset.

`Settings.test.tsx` (jsdom): Allow Bypass sends `{ claude: { allowBypass: false } }`; max running sends
`{ agents: { maxRunning: 5 } }` and refuses 99 with `aria-invalid`; adding a custom model sends the key
to `settings.saveCustomModel`, then "Key stored" shows and the key is nowhere in the DOM; an empty form
does not save. On a phone: the list alone, a section and Back (the button and the browser's), a link to one setting, a search result,
a saved change, a field in use saved by Back, and turning the phone both ways. `AgentsSection.test.tsx` taps a help text open and closed.

`SetupSection.test.tsx` (jsdom): see [setup › Tests](setup.md#tests).

`SetupRows.test.tsx` (jsdom): each [row setup suggests](#the-rows-setup-suggests) with a given reason and badge, without them, and the patch it saves; Allow Bypass off with a
Bypass default mode; the notification switch with all, some and none on, leaving `badge` and `snoozedUntil` alone; the one switch over the two pull request settings.

`e2e/phone-settings.spec.ts` (the built web app, touch): at 390 and 360px every section opens and is left, every help text of Settings
opens inside the window, a search result, the orchestrator's "Bypass on" link and a saved setting. Then, on Settings filled with long
names (`e2e/settings-setup.ts`), every section, tab and project panel with its forms open: no control outside the window, nothing to
scroll to sideways, the top bar in place; and a model preset, an API key, a check and a schedule saved by touch, a leftover's Delete
that asks first, and the recorder. At 1280px the two columns with the list's saved width, and the sizes and places of the forms. Its
pictures go to `test-results/phone/settings`. A new form in a section belongs in its `FORMS`.

`ProjectLeftovers.test.tsx` (jsdom, mock bridge): nothing is read until Show; rows show agent, last commit, merged state and size; live-agent and open-PR rows have no buttons; an unmerged delete names its commits and sends the tip it showed; a merged clean branch goes on the click; bulk actions confirm and skip blocked and dirty rows; unmounting stops the size loop (an in-flight load or delete sets no state once the block is gone, so no `window is not defined` after jsdom teardown).

`UpdatesSection.test.tsx` (jsdom): channel saves `{ updates: { channel: 'beta' } }`; Check now → Download →
progress → Restart to update only calls `updates.install({ consent: true, from: 'settings' })` after the inline confirm;
Download automatically and Install when oIDE closes start checked and save `downloadAutomatically` / `installOnQuit`;
unsigned builds show Open release page instead of Download; disabled builds explain why; errors use `role=alert`.

`CliStatusCard.test.tsx` (jsdom) runs every state of the card for each of the three CLIs, how it differs outside Settings, and Set path.
`AccountsList.test.tsx`: the Add account form with and without `startAdding`.

`AntigravitySection.test.tsx` (jsdom): the nav groups (Agent CLIs lists Claude Code and Antigravity; Models is
no nav entry), the `models` route opens Claude Code › Models with Claude Code current, the tabs switch the
route, search finds Antigravity and "Claude Code › Models"; Settings › Antigravity shows `path · version`,
Sign in opens a sign-in terminal for agy (no account), says when agy is missing, saves model / mode / Bypass /
flags under `antigravity` (agy's default clears the model), keeps an unlisted saved model selectable, and
turning Bypass off moves a Bypass default to Auto; Agents saves `spawn.defaultProvider`. The e2e spec
`apps/desktop/e2e/antigravity.spec.ts` checks the groups and Settings › Antigravity in the real app.
