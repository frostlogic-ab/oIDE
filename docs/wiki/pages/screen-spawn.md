# Screen: Spawn an agent

A 720px dialog over the Wall (`overlay: true` in `screens/registry.tsx`). Design:
[raw/design/Spawn.dc.html](../raw/design/Spawn.dc.html). Code: `apps/desktop/src/renderer/src/screens/Spawn/`
(`index.tsx` UI, `spawnModel.ts` pure form model). It builds a protocol `AgentSpec` (see
[protocol](protocol.md)) that the [agent-supervisor](agent-supervisor.md) turns into flags, env,
`--agents` JSON and the first message. Returns to [screen-wall](screen-wall.md).

## Fields → AgentSpec

| Control | Spec field | Notes |
| --- | --- | --- |
| Goal (textarea, 3 rows; drag the bottom edge to make it taller, up to 60% of the window, for long prompts) | `goal`, `title`, `autoTitle` | title = first sentence of the goal, max 80 chars (`titleFromGoal`), a stand-in: `autoTitle: true` asks the agent to name the task with `set_title` once it starts ([agent-supervisor](agent-supervisor.md#agent-named-titles)) |
| Attachments (paste into the goal, drop on it, the "Attach file" pill, or the "Sketch" pill: draw and attach as an image, [Sketch](screen-artifacts.md#sketch); click a sketch's chip to edit it) | `attachments[]` | images and files as chips in the Context row (thumbnail, name, size; click an image to preview it); sent with the first message (see [screen-focus](screen-focus.md#attachments)); kept in memory by the supervisor, not in the stored spec |
| Agent CLI (Claude Code / Antigravity / Codex; only once `agy` was found or `codex` was found and is not signed out, [antigravity](antigravity.md), [codex](codex.md)) | `provider` | default: Settings › Agents › Agent CLI for new agents (`spawn.defaultProvider`) when that CLI was found, else Claude Code. Switching sets the new CLI's default mode (unless you picked one) and moves an Antigravity or Codex agent off the project folder |
| Context chips + "Artifact, file or URL" | `context[]` | artifact (from `artifacts.list` for the project; the Artifact kind is the shared multi-select `components/ArtifactPicker.tsx` inline in the Add context panel: filter, tick several, **Add N** adds them in the order ticked and returns focus to the trigger; artifacts already in the row are not listed), file (relative path, no `..`), http(s) URL (one per Add, as before). `ContextChips` takes `max` (Plan with an agent: 10; Spawn: none; at the limit the trigger is disabled with "Up to N items of context") and `exclude` (ids never offered). Pre-filled from route `params.context` (Artifacts › Give to an agent, Files › Ask an agent) |
| Project | `projectId` | default: route `params.projectId`, else the scoped project, else the first. A draft you typed while no project was open takes one by the same rule as soon as there is one (New project), keeps everything you entered, loses a "Pick a project." error and loads that project's defaults as if you had picked it. A draft that has a project never changes it by itself |
| Work in | `workIn` | new worktree from main / from current branch / project folder |
| Account (only with 2+ Claude Code accounts, not for a custom lead model) | `accountId` | default: `settings.accounts.spawnDefault` while it exists, else the CLI's own account (unset). Options show sign-in state and the CLI's last plan usage (`accountOptions`); a not-signed-in account is disabled; a removed one is an error, never a silent fallback, except under a custom lead model, which has no account and ignores it, and once no extra account is left, when the picker is hidden and the agent runs on the default account ([claude-accounts](claude-accounts.md)) |
| Mode cards | `mode` | default: the project's `.oide/config.json` `defaultMode` when trusted (`settings.forProject`), else Settings › Claude Code › default mode (Auto). A mode you picked is kept when you switch project. Bypass card only when Allow Bypass is on |
| Antigravity: Model (a select of `agy models` plus "Antigravity's default") | `strategy: { kind: 'single', lead: { model: <slug> \| 'default' } }` | replaces the presets and Advanced model settings for Antigravity agents; the slug carries the thinking level; default: Settings › Antigravity › Model |
| Codex: Model (a select of `codex debug models` plus "Codex's default") | `strategy: { kind: 'single', lead: { model: <slug> \| 'default' } }` | replaces the presets for Codex agents; default: Settings › Codex › Model |
| Models: Cheap / Balanced / Quality / Custom | `strategy` | presets from `settings.models.presets` (built-in fallback); default: the project's `presetId` (`settings.forProject`), else Settings' default preset; hints from the canvas for built-ins |
| Advanced model settings | `strategy` | How agents pick models (one / separate subagent model / routed), a row per slot (model pills, effort), Model versions (Latest alias or a pinned version per family) |
| Advanced techniques | `techniques[]` (Settings order) | `settings.forProject({projectId})` (global + `.oide/techniques.json` + extensions; `settings.techniques` without a project); default on = `enabledByDefault` (every built-in is off on a new install); placement badge (First message / System prompt) and the text when on |
| Parallel attempts 1–6 | `attempts`, `attemptGroup` | group id generated when > 1 |
| Tools from extensions | `extensions[]`, `extensionsOnly` | `extensions.installed` with tools; checked as in the last spawn (`settings.spawn.lastExtensions`, saved on spawn), else when on for the project (`extensions.enabledFor`, its `.oide/extensions.json` included); "asks first" / "read only" labels. Every one unticked sends `extensionsOnly: true`: the agent gets no extension. With none offered (no extension has tools, or the list is not known) neither is sent: it gets every extension on for the project |

Spawn: button, or Ctrl/Cmd+Enter anywhere in the dialog (keymap `composer.send`, modal scope).
`buildSpec()` validates with `AgentSpec.safeParse` plus oIDE rules, then `agents.spawn`; returned
summaries go into the agents store at once, Settings `models.lastUsedStrategy` is saved, and the
router returns to the Wall (back if it came from there, else replace) with `highlightTiles(ids)`.

## Validation

When **Spawn agent** or **Save as schedule…** finds a problem, the dialog (which scrolls) takes the person to
the first field in form order that has an error: goal, context, project, Work in, account, mode, models
(focus / strategy), parallel attempts (`revealFirstError` in `Spawn/index.tsx`). It scrolls that field's
wrapper into view (`block: 'nearest'`, so the error text under the control shows too) and focuses its control:
the select or the goal box, the checked card of a radio group (Mode, Models), or the first enabled button
(Parallel attempts). A field that is not shown is skipped. Only a failed Spawn / Save as schedule moves focus;
typing clears the field's error and moves nothing.

Every field error is tied to its control: `Select` and `TextArea` set `aria-invalid` and `aria-describedby`
themselves; the Mode and Models radiogroups (`CardRadioGroup` `describedBy` / `invalid`) and the Parallel
attempts group do the same, so the error is read when focus lands. A strategy error shows under Models (the
model select for Antigravity / Codex), no longer as a second notice at the bottom. A context error (no single
control) and the form-level line (`errors.form`: "Attachments are not saved with a schedule…", "Each scheduled
run is one agent in a new worktree…", "Could not spawn: …") are `role="alert"`; the form-level line is scrolled
into view and focus stays on the button that was pressed.

## When the chosen CLI cannot run

While the chosen CLI is known to be missing or signed out, a notice stands at the top of the dialog, before anything is
pressed: `components/CliNotReady.tsx`, shared with the empty Agents screen ([screen-wall](screen-wall.md#empty-states)).
What counts as a problem is in `lib/cliReady.ts`.

- **"Claude Code is not installed"** (or Codex, Antigravity): the install steps of Settings (`CliInstallHelp`), **Set
  path** and **Check again**. Set path docks the draft as Minimize does, then opens that CLI's Settings section. oIDE also
  looks for the CLI again when the window gets the focus back, so an install in a terminal is found on return.
- **"You are signed out of Claude Code"**: **Sign in** opens the sign-in dialog over Spawn, for the chosen account.
- The sign-in that counts is the chosen account's. A custom lead model uses no Claude sign-in, so only a missing CLI
  stops it.
- Unknown is not a problem: before detection answered, or with a sign-in nobody confirmed, there is no notice.
- Spawn agent stays enabled. It and Ctrl/Cmd+Enter move the focus to the notice instead of starting an agent that would
  fail. Ctrl/Cmd+Enter does nothing while the sign-in dialog is open. Save as schedule… is not stopped: it runs later.
- The notice reads the CLI stores, so it goes away by itself, and the draft is untouched. Focus that was on it moves to
  the goal.
- Claude Code does not say whether it is signed in; only an agent's `init` does. So opening its sign-in sets a known
  "signed out", also one kept from before a restart, back to unknown in main (`CliService.signInStarted`, `accounts.signInStarted`). Without that the notice
  would stop every Spawn for good. Closing the dialog without signing in therefore also hides the notice, until an agent
  reports again.
- Telemetry: `cli_notice_used`. In dev:web, `?clis=missing` and `?clis=signed-out` show it.

## Save as schedule

**Save as schedule…** (a secondary button next to Spawn) checks the form as Spawn would (`buildSpec`),
refuses Bypass ("A schedule never runs in Bypass"), attachments, parallel attempts and any Work in but a
new worktree from main, then opens the rule dialog
(`components/ScheduleDialog.tsx`: Daily / On chosen days / Every N hours, the time or N, the rule in words with
the next time, and that it runs only while oIDE is open). Saving calls `schedules.save` with the spec's
project, goal, context, CLI, account, model strategy, techniques, extensions and mode (never Work in,
attempts or attachments: every run is one agent in a new worktree from main), toasts where to find it, and
closes Spawn. Ctrl+Enter while the rule dialog is open does not spawn. Main refuses untrusted projects; the first schedule switched on asks in a native dialog. See
[schedules](schedules.md).

## On a phone

What `phone:` (narrow window) and `touch:` (finger) mean, and the shared rules: [phone](phone.md). At 1280px with a mouse
nothing here applies.

- **The dialog is the screen.** It covers the visible window, above the keyboard. **Spawn agent** has a row of its own at full
  width in the footer, over Cancel and Save as schedule…; in a phone turned sideways the three share one row. The note "Runs …"
  is not shown. By touch there are no key hints (Ctrl+Enter, Shift+Tab).
- **The goal comes first**, five lines high. By touch it grows with the text, up to half the window, as there is no edge to
  drag. Enter makes a new line. Only the "not installed" or "signed out" notice stands above it.
- **Columns** (`CardRadioGroup` `phoneColumns`): Project, Work in, Account, Mode and How agents pick models in one, the model
  presets in two, each with its explanation. A model row is name, models, effort under each other; the models wrap, so custom
  ones show without scrolling sideways.
- **Finger sizes**: context chips and attachments are 44px high, and a long name is cut at the window's edge. The path or link in
  Add context has a row of its own over Add and Cancel.
- **The browser's Back** (`useBackStep`, by touch or in a narrow window) closes what is on top: the discard question, the schedule
  dialog, then Spawn, which asks first when something was typed. Under Sign in and Sketch, which have their own buttons, it does
  nothing.
- **Save as schedule** (and Edit in Settings) has one padding, the three rules side by side at 360px, days in rows of four, and
  its buttons in the footer, in view above the keyboard.
- **After Spawn agent** the new agent's row is in view and marked, also when it starts and moves to Working
  ([the Line on a phone](screen-wall.md#the-line-on-a-phone)).

## Rules

- **Antigravity** ([ADR 0030](../../adr/0030-agent-cli-providers-and-antigravity-over-acp.md)): never the project
  folder (disabled in Work in, refused by `buildSpec`); no account picker, presets, custom models or
  `models.lastUsedStrategy`; modes from `availableAgyModes` (Auto, Manual, Edit automatically, Plan, and
  Bypass when Settings › Antigravity › Allow Bypass is on); system-prompt techniques and extension tools are
  offered (they reach agy through ACP). The footer says "Runs agy acp in its own worktree".
- **Codex** ([ADR 0040](../../adr/0040-codex-over-its-app-server-protocol.md)): the same rules as Antigravity
  (`modesFor` → `availableCodexModes`, Bypass with Settings › Codex › Allow Bypass); offered only while Codex is
  not known to be signed out (`codexOffered`). The footer says "Runs codex app-server in its own worktree".
- **Bypass**: offered only when that CLI's Settings › Allow Bypass is on (on by default for Claude Code,
  off for Antigravity and Codex). A Claude Code agent may combine Bypass with "Project folder directly"
  ([ADR 0043](../../adr/0043-bypass-may-work-in-the-project-folder.md); it used to be disabled). The red warning shows while Bypass is selected, and adds "It
  edits your checkout directly, uncommitted work included." when the project folder is picked.
- **Parallel attempts need worktrees**: more than one attempt in the project folder is refused.
- **Focus**: the preset whose strategy matches the slots (model family + effort of the fields the
  strategy uses) is selected; any change that breaks the match shows Custom. Picking a preset resets
  the slots. Custom models ("Your models") are offered on the lead slot only, sent as `customModel`.
- **Model versions**: a slot holds a family alias ("opus", Latest) or an exact id (pinned). Presets
  and pills start from Settings › Model versions (`applyVersions`); the CLI receives exactly that.

## Hidden when the CLI lacks it (`CliInfo.features`)

Unknown CLI (no features) shows everything. Otherwise: modes without `mode:<name>`; effort selects
without `effort` (levels filtered by `effort:<level>`); "Routed by orchestrator" (and presets using
it) without `agents`; system-prompt techniques disabled without `append-system-prompt`; the tools
section without `mcp-config`.

## Decisions

- The Advanced model settings panel starts closed (the canvas draws it open; users asked for a shorter dialog) and opens when Custom is picked; Advanced techniques starts closed.
- Version pinning is one "Model versions" row (one select per family in use) rather than a select
  per slot: per-slot selects did not fit the 720px dialog, and Settings pins per family too.
- Footer copy "Runs claude CLI in its own terminal" is kept from the canvas although agents use
  pipes, not a pty. Antigravity and Codex read "Runs `agy acp` in a worktree" and "Runs `codex app-server` in a
  worktree". The footer is one row: the note truncates (full text on hover) so Cancel, Save as schedule… and
  Spawn agent never wrap to a second line.
- Model rows are one grid (rows are subgrids): only the orchestrator offers custom models, so its
  pill group is wider; a shared pill column keeps the effort selects (32px / 12px) aligned, as drawn.

## Keeping what the user typed
- The Spawn dialog does not close on a scrim click (`dismissOnScrim={false}`); Esc and Cancel still close it.
- Closing it (Esc, ×, Cancel) or following its Edit presets, Find more in Marketplace or Settings links asks "Discard this agent?" (Keep editing / Discard) when the user typed a goal, added context beyond what the route pre-filled, or attached files; with nothing to lose it closes at once. Ctrl/Cmd+Enter is ignored while that confirm is open.
- **Minimize** (the − button next to ×) docks the dialog as a tab in the status bar (on a phone a chip above the bottom bar)
  (`components/frame/SpawnDockTab.tsx`, `stores/spawnDock.ts`) and goes back to the screen the user came
  from (never to another Spawn route), so they can take screenshots, copy code or open artifacts while
  writing the goal. `AppFrame`'s `SpawnHost` renders the Spawn screen outside the per-route subtree, so it
  stays mounted (hidden: dialog closed, `composer.send` scope off) and keeps the goal, context,
  attachments, attempts and every other choice. The tab shows the goal's first line ("New agent" when
  empty); clicking it navigates back to Spawn with the draft's params. Its × discards the draft, asking
  "Discard this agent?" (Keep the draft / Discard) when there is work to lose. Minimize is disabled while
  the agent is being spawned. Opening Spawn again while a draft is docked (header button, Give to an
  agent, Start an agent, Run again, history) brings the draft back: an untouched draft follows the new
  params; an edited one keeps its work and, when the new params are for the same project (or name
  none), gains the new context chips, takes the new goal only if its own is empty (still not counted
  as typed work) and the board card only if it had none; a toast says when it kept its own goal or
  card, or stayed as it was because it is for another project. A route it already handled (back /
  forward) changes nothing. Focus moves to the tab on minimize. A crash in the Spawn screen shows the
  error panel over the screen area and drops a docked tab (with an error toast when docked).
  Telemetry: `spawn_dock_used` (`minimize`; `restore` whenever a docked draft comes back; `discard`).
  The first time ever a draft is docked, a one-time teaching tip (`OnceTip` id `spawn.minimized`,
  see [design-system](design-system.md#teaching-tips)) points up at the tab: "Your draft is parked
  here", click it to pick the draft up again, × discards it. Clicking the tab or its × closes the tip.
- The "Edit techniques in Settings" link opens Settings › Techniques (section id `tech`; a wrong id used to open Claude Code).
- Esc inside the inline "Add context" panel closes only that panel and returns focus to its
  "+ Artifact, file or URL" trigger.
- While an attachment is still being read (`atts.busy`), submit is blocked and the button reads
  "Attaching…", so a pasted screenshot is never dropped by a quick Ctrl+Enter.

## Tests

`screens/Spawn/spawnModel.test.ts` (defaults, route pre-fill, routed spec with attempts and group,
Bypass refusals, required fields, custom model, preset matching, versions, summaries, CLI gating) and
`screens/Spawn/Spawn.test.tsx` (jsdom: context chips from params, 3 routed attempts → `agents.spawn` →
Wall with highlighted tiles, Ctrl+Enter, empty goal, Bypass with the project folder, Allow Bypass off,
Custom focus on slot change, first-error focus: goal, Mode on Save as schedule with Bypass, goal before
mode, the attachments alert scrolled into view, the notice of a CLI that cannot run: focus, Check again, Set path, Sign in,
another CLI or account). `main/handlers/sign-in.test.ts`: opening the sign-in clears an old "signed out".

`SpawnAntigravity.test.tsx` (jsdom): no Agent CLI picker while only Claude Code is found; an Antigravity spawn
sends `provider`, the picked agy slug as a single strategy, no account or custom model; the project folder is
disabled and left when switching; a Work in error (project folder held anyway) focuses Work in, described by its error; Settings › Agents › Agent CLI for new agents preselects Antigravity with its
default model; `buildSpec` checks Bypass against Settings › Antigravity, refuses the project folder, sends
`default` for agy's own model, and ignores a removed Claude Code account.

On a phone, `Spawn.test.tsx`, `SpawnCodex.test.tsx`, `SpawnAntigravity.test.tsx` and `ContextChips.test.tsx` cover Back, the columns
and a draft that keeps its CLI, model and mode over Minimize. `e2e/phone-spawn.spec.ts` does it by tapping, at 390 × 844, 360 × 800
and 420px high: every option for each CLI, context, Minimize and Back, a schedule made and changed, agents started, the new one's row in view among 14 others.

## One-time teaching tips

The first time they matter, one-time teaching tips ([design-system › Teaching tips](design-system.md#teaching-tips)) point at: inside the dialog (`inDialog`, one at a time): `spawn.context` (+ Artifact, file or URL), `spawn.work-in` (own worktree vs the project folder; Claude Code agents) and `spawn.minimize` (park the draft).
