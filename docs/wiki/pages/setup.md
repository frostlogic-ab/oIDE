# First-run setup

Setup leads a new person through six steps they can each skip: How you work, Agents, Voice, Suggested settings, Vault, First
project. Decisions: [ADR 0070](../../adr/0070-first-run-setup.md). Design: the artifact "First-run setup wizard".
The guide for people is [Getting started](../../site/guide/getting-started.md); the orchestrator reads `features/setup.md` and `features/projects.md`.
Related: [what's new](whats-new.md), [telemetry](telemetry.md), [protocol](protocol.md), [storage](storage.md).

**Built so far:** what setup remembers, its commands, the window's store, the screen with its step list, Skip and Back, the steps
[How you work](#how-you-work), [Agents](#the-agents-step), [Voice](#voice), [Suggested settings](#suggested-settings), [Vault](#vault) and
[First project](#first-project), the last page [Ready](#ready), each project's setup list in Settings › Projects, and
[Settings › Setup](#settings--setup). The ways in are that section, [the tab in the status bar](#the-tab-in-the-status-bar), the command
**Set up oIDE** (`oide.setup`) in the command bar, and the orchestrator (`ui_open`, screen `setup`). On the very first start it
[opens by itself](#opening-by-itself). The e2e has `OIDE_E2E_SETUP` ([testing](testing.md)): `left`, a step that every window opens on, or empty for a first start; packaged builds and the Docker image never read it.

## What is remembered

`SetupState` (`packages/protocol/src/setup.ts`), in the `ui_state` table under `setup`:

| Field | Meaning |
| --- | --- |
| `answers.subs` | Subscriptions they have: `claude`, `codex`, `antigravity`. Empty: they unticked them all |
| `answers.multi` | More than one Claude account |
| `answers.work` | `auto` (on their own, from a board), `many` (side by side), `one` (one at a time) |
| `answers.land` | How finished work should land (`LandingMode`); offered in each project, never set from here |
| `answers.care` | What matters more: `mistakes`, `balance`, `plan` |
| `voice` | `type` when they chose to type instead of talk |
| `visited` | Steps they have left once: `how`, `agents`, `voice`, `suggested`, `vault`, `project` |
| `origin` | `fresh` or `existing` profile |
| `opened` | Setup opened by itself. Opening it from Settings or the status bar does not count |
| `left` | They left setup, its page or oIDE closed while it was open, or something else opened oIDE |
| `tabShown` | Unfinished setup shows in the status bar. Starts true for `fresh`, false for `existing` |

An answer is absent until it is given. Answers only make suggestions: no setting changes with them. Whether a step is
**done** is not kept here. The screens read it from the real settings, CLIs, Vault and projects.

Reading is lenient: a value oIDE does not know is dropped and the rest stays. A record that is no JSON starts over.

## A new profile

`SetupService` (`apps/desktop/src/main/services/setup.ts`) is made in `core.ts` **before** `WhatsNewService`, which records its
version at once. The profile is `fresh` when `whats-new.last-version` is absent and `profileUsedBefore` is false (no project,
privacy question never shown or answered); What's new uses the same check. The origin is stored on that start and never
worked out again.

`setup.claimOpen` answers true once per profile, to the first window that asks on a fresh one, and records `opened`. When no
window asked in earlier runs and the profile is used by the next start, it answers false: that person already works with oIDE.

When oIDE starts and setup was opened but never left, `left` becomes true, so setup does not count as open.

## Opening by itself

Once, on the very first start of a new profile, in one window or browser tab. `beforeFirstPaint` (`lib/boot.ts`) asks `setup.claimOpen` before
React draws anything, so the empty Agents screen never shows first, and puts the window on How you work with nothing to go
back to. A main that does not answer holds the window up for 2 s at most (`FIRST_SETUP_WAIT_MS`); a late yes still opens setup, unless the person went to another screen.

- **Something else opened oIDE**: a file waits to be opened (`OpenFiles.waiting`, which first looks at every path given so far), or the page is
  that of a tapped notification (`taken`, web only). That uses the one time up: `opened` and `left` are set together, and setup waits in the status bar.
- **Left without leaving it**: a reload, a crash of the page, its window or tab closed. Main keeps which window has setup (`openedIn`) and sets
  `left` when the same window asks again, when it closes (`MainContext.windowOf`) or when the tab's event stream ends (`onTab`). A lost network ends that too; the page is then still on
  setup and nothing changes on it.
- **What follows**: while `opened` is set and `left` is not, the [privacy question](telemetry.md) waits in every window. After it come the tab
  and its tip, in that order. What's new has nothing to show on a new profile, and never shows over setup.
- No `setup_opened` goes with it: nobody has answered the privacy question by then, so only the bare screen view `/setup` is sent.

## IPC

Handlers: `apps/desktop/src/main/handlers/setup.ts`, registered in `domain.ts` with the other handlers of desktop and web.

- `setup.get` → `SetupState`.
- `setup.update { answers?, voice?, visited?, left?, tabShown? }` → `SetupState`. Only what is given changes; `visited` adds
  steps; `voice: null` goes back to talking. `origin` and `opened` are refused.
- `setup.claimOpen { taken? }` → boolean ([opening by itself](#opening-by-itself)).
- Event `setup.changed` (`SetupState`), to every window, only when something changed.

The orchestrator may call `setup.get` and `setup.update` without a countdown, as they change no setting. `setup.claimOpen` is in
`ORCHESTRATOR_LEFT_OUT`.

## The screen

Route `setup { step? }`: a `SetupStep`, or `finish` for Ready. Without a step it goes to the first one that is not done, and stays
there when that gets done. It fills the window (`ScreenDef.fillsWindow`, [desktop-shell](desktop-shell.md#screens-and-the-frame)).
Skip setup is in the frame's top bar (`SetupHeader.tsx`), so there is a way out while the screen loads or after it failed; Ready has Go to Agents.

`screens/Setup/index.tsx` draws the list, the step and the bar. **Each step is one file in `screens/Setup/steps/`**, starting with
`StepIntro`: its heading takes the focus when the step opens. A step that throws leaves the list and the bar working.

- **Marks** (`StepList.tsx`): current (`aria-current="step"`), done (tick), skipped (dashed circle, "Skipped"), or an empty circle.
  Voice shows its download in percent instead while that runs.
- **The bar**: Back, then Continue, or Skip this step while the step still asks for something (`goesOn`). Suggested settings, Agents
  with a CLI that can start, and Voice while it downloads go on with Continue.
- **Leaving** (`useSetupVisit.ts`): going away from a step marks it visited. Any other screen, whichever way it opens, sets `left`.
  The screen saves this itself. While it has not loaded, or after it failed, Skip setup (`leaveSetup`) saves the same: the step of the
  route as visited, and `left`. `setup_left` is then not sent.
- **On a phone** ([phone](phone.md)) it is one column. The list is a sheet behind "Step 2 of 6" in the bar, which stands above the safe area and gives
  way to the on-screen keyboard. Toasts, the voice pills ([voice-in](voice-in.md), [voice-out](voice-out.md)) and web mode's
  connection banner ([web-mode](web-mode.md)) stand above the bar at every width (`--toast-lift`).

`openSetup(from, step?)` (`lib/setup/open.ts`) is what an entry point calls: it opens that step, else the first one that is not done, or Ready, and sends
`setup_opened`. Where setup is open already it does nothing, so the orchestrator never moves a person to another step.

## How you work

`steps/HowYouWork.tsx` asks four questions; the values are in the table above.

| Question | Choices |
| --- | --- |
| Which subscriptions do you have? | Claude, ChatGPT, Google; any number. With Claude: More than one Claude account? Yes or No |
| How should agents work for you? | On their own, from a board; Several side by side; One at a time, with me |
| How should finished work land? | Pull request, Merge into main, Manual |
| What matters more? | Catching mistakes, A balance, Making my plan last |

- Nothing is chosen at first, and no answer calls `settings.update`.
- Each answer shows at once and is saved with its own `setup.update`, one after the other, so a quick second tick keeps the
  first. One that cannot be saved goes back to what is kept, with an error toast.
- Unticking Claude hides the accounts question and keeps its answer: read `answers.multi` only together with `claude` in `answers.subs`.
- They are native checkboxes and radios in a `fieldset`; the whole card is the label. On a phone the cards stand below each other.

## The Agents step

`steps/Agents.tsx` puts on one page what Settings spreads over four sections. It draws the parts of Settings, not copies of them.

- **A card per subscription** of How you work, Claude Code when there is none: `CliStatusCard` with `place="notice"`
  ([screen-settings](screen-settings.md#the-cli-status-card)). **Also works with** adds another CLI to `answers.subs`, and its card takes the focus.
- **Not checked is no problem.** oIDE cannot know that Claude Code is signed in before an agent ran, so the card says that a CLI which
  works in the terminal is signed in and that oIDE knows for sure once an agent starts. The bar says Continue. No button spends the plan to find out.
- **Missing**: the vendor's install command, which oIDE never runs, and Set path, which leaves setup for the CLI's section in Settings.
- **Accounts**: with more than one Claude Code account, or `answers.multi` with `claude` in `answers.subs`, `AccountsList` is in the Claude Code card. With only one account
  the Add account form is open, without taking the focus from the step's heading.
- **Sign in** opens the sign-in dialog of the frame; closing it checks again ([claude-accounts](claude-accounts.md)).
- **Also on this computer** (`steps/ComputerTools.tsx`). git comes from `app.diagnostics`: found, older than `MIN_GIT`, or missing, with git's
  download page. gh needs two answers: `app.diagnostics` finds it, `git.prAvailable` without a project knows its sign-in. It is not found, found
  but not signed in, or ready; needed when the person chose pull requests, else optional. Check again asks for both, gh's sign-in second and with `refresh`,
  as main otherwise trusts a "no" of gh for 15 seconds. It also finds a git or gh installed while oIDE runs
  ([reliability](reliability.md#startup-diagnostics)).
- **In web mode** every text says that the CLIs, their sign-in folders, git and gh are on the computer oIDE's server runs on.

## Voice

`steps/Voice.tsx` draws the step; `steps/voiceSwitch.ts` (`useVoiceSwitch`) switches things on and off, outside the step, because the
download outlives it. "Where should voice run?" has the voice modes of [Settings › Orchestrator](voice-in.md#setting-up-voice) and
"I'd rather type".

- **On this computer** (On the server in web mode): **Set up voice**, with the size of what is missing (`voiceSetup.status.bytes`), saves
  `orchestrator.enabled`, starts the orchestrator, then starts the one download of [voice setup](voice-in.md#setting-up-voice). A start
  that fails shows its reason on the page and downloads nothing. The four parts under it show their state; Microphone has none, because
  oIDE cannot read that permission.
- **Cancel** stops the download, and turns the orchestrator off when Set up voice had turned it on. That is forgotten once voice is
  ready, when the orchestrator was turned off elsewhere, and when the window is loaded again: Cancel then leaves it on.
- **A cloud voice**: `CloudVoice` from Settings, without its model and voice rows. The mode and the switch are saved together, only once the
  key is stored. A key that was already there gets **Switch on**.
- **I'd rather type** acts when picked: it stores `voice: 'type'`, stops a download under way, takes back the voice offers for this session
  (`voiceSetup.dismiss`, and the one for spoken replies) and turns the orchestrator on. Picking a voice again stores `voice: null`.
- **The CLI**: when the one in Settings cannot start an agent here and another can, the orchestrator is saved on that one with its default
  model (`orchestratorCli` in `lib/setup/steps.ts`). With none, a note leads to Agents and every way to switch it on is off.
- On plain HTTP in web mode a note says that the microphone needs HTTPS, and there is nothing to try.

### Trying it

Once voice is ready (both models here, or the cloud key stored) and the orchestrator is on, `steps/VoiceTry.tsx` takes the place of the
choices. Where voice runs is then changed in Settings › Orchestrator.

- **The circle** listens at once, also while held with Space or Enter, and sends when let go, wherever the pointer is. By touch a tap starts
  and a tap sends. Leaving the page while it is held lets go of it. Push to talk works beside it.
- **The state** follows `orchestratorLook`, in an `aria-live` region: Hold <the keys that are set> and talk, Listening…, Working it out… (from the
  moment it is let go), Speaking. A tapped request says how it is sent.
- **What was said and the reply** are the real ones: `useVoiceIn` (`partial`, then `last`, kept here) and the orchestrator's thread. `replyTo` takes the
  replies after the person's new line, so an old answer to the same question never shows. They are gone once the person leaves the step.
- **The pills** leave out what the page shows (`useVoiceOnPage`): the words, a refused microphone and blocked sound. Other errors, offers and
  notices still show there.
- **Signed in**: "Claude Code is signed in: the orchestrator just ran on it." shows after a reply here, when that CLI reported its sign-in. It names the CLI the
  orchestrator's agent runs on.
- **It stopped**: `OrchestratorStopNotice` with `inSetup`: Sign in opens the CLI's own sign-in, Add an agent opens the Agents step, a plan limit says when it
  resets, an error gives its reason. Only the person's Start again, or their next words, start it. When its CLI cannot start here and another can,
  Start again is **Start on Codex** (the other's name): it saves the orchestrator on that one first (`startOnOther`), and what was said stays.
- **Microphone refused** (`useVoiceIn.failure`, [voice in](voice-in.md#what-came-of-a-press)): Try again opens the microphone and listens until a pause; Type for now is I'd
  rather type. Try again takes the focus from the circle and ignores a key that is still held from there.
- **Wake word** (local voice only) and **Push to talk** with Change are the rows of Settings › Orchestrator, with the warning when another app holds the keys.

## Suggested settings

`suggestions` in `apps/desktop/src/renderer/src/lib/setup/suggestions.ts` is the pure function from the answers and the current settings to
what this step suggests. There are no settings of its own, and nothing changes until the person uses a suggestion.

| Answer | Suggestion | Setting |
| --- | --- | --- |
| Subscriptions without Claude | Agent CLI for new agents: the first one chosen | `spawn.defaultProvider` |
| On their own, or several side by side; not "making my plan last" | Ask an independent reviewer: on | `agents.verification.reviewer` |
| On their own; not "making my plan last" | Max agents running at once: 4 | `agents.maxRunning` |
| On their own, with two or more sign-ins | Accounts Autopilot uses: Least usage | `agents.autopilot.pick` and `pool` |
| Pull request or Merge into main | Keep waiting branches current with main: on | `agents.landing.keepCurrent` |
| Catching mistakes | Default focus: Quality, and Allow Bypass permissions: off | `models.defaultPresetId`, `claude.allowBypass` |
| Making my plan last | Default focus: Cheap | `models.defaultPresetId` |

- **No answer on how agents work** counts as "on their own". The page says so, with a link to the questions.
- **In use** is a setting that is there already or goes further: Max running 6 stays, and so does a default CLI among their subscriptions.
- **Least usage comes with its pool**, as without one Autopilot uses Spawn's default. The pool is every sign-in that is not known to be signed
  out or missing its CLI, unless the person saved a pool of two or more before: that one stays. It is suggested once every CLI has answered.
- **Allow Bypass off** also moves a Bypass default mode to Auto, as in Settings (`allowBypassPatch`).

`steps/Suggested.tsx` draws [the settings' own rows](screen-settings.md#the-rows-setup-suggests) with the reason and a "Suggested: …" badge. A row
saves its own setting at once. **Use all N** sends one `settings.update` with every open suggestion (`patchOf`). Then it says All in use, and
with nothing to suggest "Your answers match oIDE's defaults". **Already on** has the switches for what oIDE does by itself.

## Vault

`steps/VaultStep.tsx`, step 5, says what the [Vault](vault.md) is for and offers the one next thing to do. It follows `useVault`; the dialogs are those of
the [Vault screen](screen-vault.md#the-dialogs).

| The Vault | On the step |
| --- | --- |
| None | "No vault yet", Create vault… (`openVaultDialog('create')`, which goes on to the recovery code), and that agents work without one |
| Unlocked | "Your vault is ready", Add entry |
| Locked, so made earlier | "Your vault is locked", Unlock |
| Refused: a server without HTTPS | `NeedsHttps` in place of the button |
| Main has not answered | nothing about it |

- **The example request** has the frame and button styles of the real card (`askFrame.ts`, `VaultCard.tsx`), so Deny is not red as in the design. It is a
  picture: spans under `aria-hidden`, without focus or clicks, and one sentence for a screen reader. When the real card's buttons change, change `ANSWERS` too.
- **Add entry** leaves setup for the Vault screen with the form open (`navigate('vault', { add: true })`). The step is then visited and setup left, as with
  any other screen, and Back returns to the step.
- When the state changes, its words take the focus (`useStateFocus`, shared with the Vault screen).

## First project

`steps/FirstProject.tsx`, step 6. Below it, always, "Next, in the project's own settings" says what Checks, Dependencies, How work lands
and A board mean, before the person meets them there.

- **Without a project** it has the New project dialog's three ways in, on the page: the same component, `NewProjectWays`
  ([new-project](new-project.md#one-component-two-places)), with Initialize git, the clone's progress and Cancel clone. In web mode the folder
  picker is the server's, as in the dialog. Nothing shows before main said which projects there are.
- **When it is added**, trusted or after "Not now", the project's settings open on its [setup list](#a-projects-setup-list). **Go on with setup**
  there leads to Ready.
- **With a project**: its name, "N of 5 parts set up" (`useProjectParts`, the same count as the list's), and Go on setting it up, or Open its
  settings when all five are done. That last one opens the panel, so a list the person hid stays hidden.
- **With several**, the one used last (`lib/setup/lastUsedProject.ts`): whose agent did something last, or that was added since.
- **Leaving while a clone runs** does not stop it: see [new-project](new-project.md#leaving-while-a-clone-runs).

## Ready

`steps/Ready.tsx`, the last page: what works now, what each open step leaves the person without, and what to say first. It keeps nothing.

| Heading | When |
| --- | --- |
| oIDE is ready | all six steps are done |
| Nothing is set up yet | none is |
| You can start now | an agent can start on some CLI (`agentsUsable`) |
| Add an agent to start | none can: missing or signed out |
| Looking for your agents… | the CLIs have not answered yet |

- **The line under it** says how many of the project's [five parts](#a-projects-setup-list) are left once all steps are done, else where the rest waits. It names the status
  bar only with `tabShown`, and never on a phone, which has none.
- **What to say first** shows while the orchestrator is on and a CLI can run it. `useTalk` decides how: hold the push to talk keys that are set
  (`orchestrator.pushToTalk`), tap the microphone by touch, or click the circle and type. Typing is for who chose it, and for where voice does not work (yet): models
  missing or downloading, voice not available, web mode without HTTPS.
- **Where voice runs** is `voiceRuns` (`steps.ts`): the cloud voice in use when it has its key, else the local models, as when a person talks.
- **A line per step**: a fact from the real settings when it is done, else what is missing and Set up, which opens the step. "Checking…" until main has answered.
- **The project** is the one added last. Its line counts the five parts, with Go on to its setup list while some are left, which leads back here (`from: 'setup'`). A part that can't be read
  leaves the count out.
- **The bar** (`ReadyActions`) has Go to Agents, and Open the board when that project has a board with a queue, the first of them. Both leave setup. On a phone
  the two stand under Back and All steps.

## Settings › Setup

`screens/Settings/SetupSection.tsx`, section id `first-run` (`setup` is the anchor of a project's setup command): the permanent way back, for
everybody. People who used oIDE before setup existed get this section and a line in What's new. It is first in the
[section list](screen-settings.md#layout), above the groups, with how many steps are done ("4 of 6").

- **The six steps**, each with its mark (`stepMark`, the same as in the setup screen: done, skipped, not done), a line on what it is about, and
  **Set up** or **Change**, which open that step. **Go on with setup** opens the first step that is not done; it is gone once all six are.
- **Projects**: each open project with "N of 5 parts set up" (`useProjectParts`) and **Go on**, or **Open** when all five are done. Both lead to
  its [setup list](#a-projects-setup-list), also when it was hidden.
- **Reminder**: "Show unfinished setup in the status bar" is `tabShown`: on for a `fresh` profile, off for an `existing` one until they turn it on.
- While main has not answered for a step it has no button, and the list has no count.

## The tab in the status bar

`components/frame/SetupTab.tsx`: "Setup 2 of 6 done", after the Agent CLIs and before a minimized Spawn draft. On a phone it is a chip above the
bottom bar ([phone](phone.md#the-frame)). `setupTab` (`lib/setup/steps.ts`, pure) says whether there is one.

- **It shows** while `tabShown` is on, setup was left once and a step is not done. For an `existing` profile `tabShown` is only on because the person
  switched the reminder on, so the tab shows at once there, without a visit to setup.
- **It waits** until main has answered for every step: until then the count, and the step a click leads to, would be wrong.
- **A click** opens the first step that is not done (`openSetup('status_bar')`).
- **The ×** saves `tabShown: false`, so it goes in every window, and says "Setup stays in Settings › Setup". The reminder there brings it back.
- **It goes by itself** once all six steps are done, wherever they were set.
- **Its tip**, `setup.resume` "Finish setup any time", takes the place of `settings.intro` for who has the tab. Who saw one of the two never gets the
  other (`useSettingsTipDue`), until Show tips again. While it is not known whether there is a tab, neither shows. Both, and the command bar's tip after them, wait
  until the privacy question is over in this window (`stores/privacyQuestion.ts`).

## When a step is done

`stepDone` in `apps/desktop/src/renderer/src/lib/setup/steps.ts`, pure; `facts.ts` reads the stores. What was set elsewhere in oIDE counts.

| Step | Done when |
| --- | --- |
| How you work | `work` is answered and at least one subscription is chosen |
| Agents | A CLI is found and not signed out (for Claude Code: on any account), and the step was visited or the sign-in is known to work |
| Voice | The orchestrator is on, and: both local models are here, or the cloud mode in use has a key, or they chose to type |
| Suggested settings | Visited |
| Vault | One exists, locked or not |
| First project | There is one |

While main has not answered, a step is `undefined`: not done, not called skipped, and not reported as newly done when the answer comes.

## In the window

`apps/desktop/src/renderer/src/stores/setup.ts` (`useSetup`): `state` (null until main answered), `update`, `claimOpen`.
In `pnpm dev:web` the mock is an existing profile; `?setup=fresh` makes it a new one, on which setup opens by itself, and `?setup=<step>`
(`how` … `project`, `finish`) opens the screen there. `&subs=claude,codex&work=auto&land=pull_request&care=mistakes` answers the
questions, and `&clis=all` adds the other two CLIs. `?setup=agents` with `&clis=missing`, `unchecked`, `signed-out` or `all` shows the
states of the Agents step, with the answers the design has beside them.
`?setup=project&wall=no-projects` shows First project without one; `&folder=git|plain` (`lib/mock/newProject.ts`) lets the folder picker
answer with a repository or with a folder without git, and a clone run.
`?setup=voice&voice=setup` is the Voice step before its button is pressed;
`&voice=downloading&orchestrator=idle` while it downloads.
Ready with all of it done but Suggested settings, which counts once opened:
`?setup=finish&subs=claude,codex&work=auto&clis=all&voice=downloaded&vault=unlocked`; with nothing: `?setup=finish&clis=missing&wall=no-projects`.
`&vault=locked|unlocked|insecure` (`lib/mock/vault.ts`) shows the Vault in another state than none.

## A project's setup list

What Autopilot needs from a project, as a list on top of its settings ([screen-settings](screen-settings.md#project-setup-list)), not a second
wizard. `projectParts` (`apps/desktop/src/renderer/src/lib/setup/projectParts.ts`) is the pure function that says which of the five parts are
done, from the real settings, and `projectPartsDone` counts them. A part is `undefined` while it is being read.

| Part | Done when | The list's button |
| --- | --- | --- |
| Trust | the project is trusted | Trust this project… (`useSetTrust`, the native trust question) |
| Dependencies | there is a setup command or a lockfile, or the project turned the install off (`checks.forProject` › `setup`). No lockfile and no command: not done | Setup command |
| Checks | declared and accepted on this computer | Add all N…: the checks found in its scripts, in one `checks.save`, which adds, saves and accepts them with one native question. None found, or a `checks.json` that can't be read: Open the checks editor. Declared but not accepted: Accept all N… (`checks.accept`, which writes nothing) |
| How work lands | `agents.landing.mode` has an entry for the project | Use what they said in setup (`answers.land`), or Keep Manual, which saves `manual` so that a choice differs from the default. Both save through `saveLandingMode` (`ProjectLanding.tsx`). Merge into main waits for accepted checks; without a remote or `gh` the row says so |
| Board | the project has a board with a queue (`useQueueBoards`) | Create a board… (New artifact with Board chosen and the title "<project> board"), else Open the board |

Cancelling a native question changes nothing and shows no error. `openProjectSettings(projectId, 'project-setup')` opens the list, also after
Hide. The anchor `setup` is the Setup command.

## Telemetry

The events are in `events/setup.ts` ([telemetry](telemetry.md#setup-eventssetupts)); the screen sends `setup_left` and
`setup_step_done`, `openSetup` (from Settings › Setup, the tab, the command and the orchestrator) and `goOnWithSetup` (Go on with setup in a [project's settings](screen-settings.md#the-way-back), which
opens Ready) send `setup_opened`. Suggested settings sends `setup_suggestion_used` per suggestion that goes from open to in
use, by its row or by Use all. A project's setup list sends `project_setup_part` when a part it saw not done is done, also when that
happened on another screen (a board). Never an answer.

## Tests

`lib/setup/projectParts.test.ts` and `screens/Settings/ProjectSetupList.test.tsx` (renderer): the five parts and the list.
`apps/desktop/src/main/services/setup.test.ts`: the real handlers, router and `ui_state` table, with oIDE started again on the same profile.
In the renderer: `lib/setup/suggestions.test.ts` (each line of the table) and `screens/Setup/steps/Suggested.test.tsx` (its page),
`lib/setup/steps.test.ts` (each step's rule), `screens/Setup/steps/HowYouWork.test.tsx` (the questions),
`screens/Setup/steps/Agents.test.tsx` (the Agents step: the design's five states, git, gh, web mode),
`screens/Setup/steps/Voice.test.tsx` (the Voice step), `screens/Setup/steps/VoiceTry.test.tsx`
(trying it, with the real voice controller and pills), `screens/Setup/steps/VaultStep.test.tsx` (the Vault step),
`screens/Setup/steps/FirstProject.test.tsx` (the ways in, leaving during a clone, how far a project is, and the way to Ready),
`screens/Setup/steps/Ready.test.tsx` (Ready: the design's three states, each heading, talking and typing, the board),
`screens/Settings/SetupSection.test.tsx` (Settings › Setup: the design's three states, a step set up elsewhere, the reminder),
`components/frame/SetupTab.test.tsx` (the tab, and which of the two first tips shows),
`screens/Setup/Setup.test.tsx` (the screen) and
`components/frame/AppFrame.test.tsx` (the frame around it).
`lib/boot.test.ts` (opening by itself), `components/TelemetryConsent.test.tsx` (the privacy question waits).
`apps/desktop/e2e/setup-walkthrough.spec.ts`: [the walkthrough](#the-walkthrough).
`apps/desktop/e2e/setup.spec.ts`: the first start, up to the tip and a restart; quitting in the middle; a file that opened oIDE; two tabs and a reload in the web app; profiles that were used before.
`apps/desktop/e2e/setup-voice.spec.ts`: trying voice in a real browser on the built web server, on a profile without a project.
Also that the voice pill stands above the bar after Continue, and 38 px from the bottom on a screen without one.
`apps/desktop/e2e/tips.spec.ts`: leaving setup, the tab's tip and its ×, and oIDE started again.

### The walkthrough

`setup-walkthrough.spec.ts` goes from a fresh profile through all six steps, a project and its five parts, Ready and Settings › Setup, to Autopilot
switched on with its readiness panel. Twice: in the desktop app with the keyboard only, and in the web app on a phone (390 px) by touch. Run it
from `apps/desktop` after `pnpm run build:web`; it takes about two minutes.

- **The pictures** are in `test-results/setup/desktop` and `test-results/setup/phone`, one per screen, numbered as the steps, to hold beside the design. Playwright
  empties the folder when the next run starts.
- **Every screen fails it** (`look`) on a control without a name or text under 4.5:1 (`e2e/readable.ts`), and on a phone on what a finger cannot reach or hit.
- **Every Tab fails it** when the focus is nowhere, out of view, behind something else, or shows no ring (`focusFault`).
- **Not walked**: the download of the voice model, which needs the network. The spec picks I'd rather type, puts empty files of the right size in the model's folder, and
  tries voice with a recorded sentence and `OIDE_E2E_STT`. So the voice cannot speak the reply, and a notice says so in that picture.
