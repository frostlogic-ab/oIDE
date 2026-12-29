# New project

How a project starts. One dialog, **New project**, replaces the bare folder picker that "Open project"
used to be; [first-run setup](setup.md#first-project) has the same ways in on its page. Code: renderer
`components/NewProjectWays.tsx` (the tabs and their panes) and `components/NewProjectDialog.tsx` (state in
`stores/newProject.ts`, mounted once in `App.tsx`), main `services/projects.ts` (`ProjectsService`), git
`packages/git/src/clone.ts` and `GhCli.listRepos` (`gh.ts`), shared validation
`packages/protocol/src/newProject.ts`. Every way in: the Projects sidebar +
([screen-wall](screen-wall.md)), the Wall's "Start a project" empty state (one button per tab),
Source control's empty state ([screen-source-control](screen-source-control.md)), the Spawn notice
([screen-spawn](screen-spawn.md)), and the command bar (Open project folder…, Clone repository…,
New repository…; see [desktop-shell](desktop-shell.md)).

## Tabs

| Tab | What the user does | Command(s) | Result |
| --- | --- | --- | --- |
| Open folder | Picks a folder (`dialog.pickFolder`, so main accepts the path) | `projects.open { path }`; on `not_a_repo` the dialog offers **Initialize git** → `projects.initFolder { path, commitFiles }` | A repository opens as before (its top level, trust prompt). A plain folder gets `git init` and a first commit: its files (`git add -A`, so `.gitignore` applies) or an empty commit. A broken `.git` is never touched (`conflict`). |
| Clone repository | Types a URL, `owner/repo`, or a github.com page link (`normalizeCloneInput`), or picks one of their GitHub repositories; chooses a location; folder name defaults to the repo name (`repoNameFromUrl`) | `projects.githubRepos`, `projects.clone { url, parent, name, source }`, `projects.cancelClone` | `git clone --progress --no-recurse-submodules -- <url> <parent>/<name>`; progress streams as `projects.cloneProgress { phase, percent? }` (at most ~10/s); then the trust prompt (someone else's code). Cancel → null, and the folder is gone. |
| New repository | Name, location, "Add a README.md" | `projects.create { parent, name, readme }` | `<parent>/<name>` created (an empty existing folder is reused), `git init`, README (or nothing) and a first commit, opened **trusted** (the user just made it). |

Every new checkout gets a first commit because agents branch their worktrees from `HEAD`
([git-worktrees](git-worktrees.md)); an unborn branch has nothing to branch from. The branch is `main`
unless the user's `init.defaultBranch` says otherwise. The commit is the user's own identity: with no
`user.name` / `user.email` configured, main refuses before creating anything (`unavailable`, reason
`no_identity`) and the dialog shows the `git config --global` commands. oIDE never invents an identity.

### Without git

When git cannot be started, main answers `git_missing` from all four commands, whatever the folder is, before
anything is created. The dialog says "oIDE needs git, and it is not installed on this computer", links to
`git-scm.com/downloads` and, on Open folder, offers **Try again** (the same folder, no second pick) and never
Initialize git; on the other tabs the submit button is the retry. macOS's placeholder `/usr/bin/git`, which only
says the developer tools are missing, counts as no git.

Try again needs no restart. A running program keeps the PATH it started with, so when git is not found main also
looks where the installers put it (`toolInstallDirs`: `Git\cmd` under Program Files or the user's Programs folder
on Windows; Homebrew, `/usr/local/bin` and MacPorts on macOS) and puts that folder first on its own PATH, so
terminals and agents started later find git too (`adoptInstalledGit`, `packages/git/src/bin.ts`). A git
installed anywhere else needs a restart on Windows and macOS.

The location is remembered in `localStorage` (`oide.newProject.parent`), else it defaults to the folder
that holds the first open project. Main only accepts a location picked this session or the folder that
holds an open project, so after a restart the remembered location may be refused (`forbidden_path`):
the dialog then asks for it with the folder picker and retries.

Layout: the dialog body never scrolls sideways (the shared top-positioned `Dialog` clips horizontal
overflow). On the Clone tab, Location and Folder name share a `minmax(0,1fr) / minmax(0,180px)` grid, so a
long location path truncates with an ellipsis instead of pushing Folder name out of the dialog. The
Repository placeholder stays short (`https://github.com/owner/repo.git or owner/repo`); the hint names
the SSH form.

## One component, two places

`NewProjectWays` is the tabs, the three panes and what follows a project that was added. The dialog and setup's First project step draw
it; each keeps the open tab and `busy` itself. `onCancel` is the dialog's Cancel. Without it the panes stand on a page: the main button
comes first, under the text, the buttons do not stick to the bottom on a phone, and no field takes the focus.

### Leaving while a clone runs

The dialog stays open while a command runs, but a page can be left. The clone then goes on, and nobody is moved when it ends:

- On leaving: "Still cloning shop. oIDE tells you when it is done."
- Done: the toast "Cloned shop" with **Set it up**. Cancelled or failed: a toast says so. An open or create that ends after leaving does the same.
- The running clone is in `stores/cloning.ts` (`useCloning`), so the Clone tab, on the page or in the dialog, shows its progress and Cancel
  clone again. Setup opens on that tab.

## After it is added

- **On to its setup list.** The dialog closes, a toast names the project, and Settings › Projects opens on its
  [setup list](setup.md#a-projects-setup-list), after all three tabs and Initialize git. Trusted or not: after "Not now" the list starts
  with Trust.
- **One that was open already is not new**: only the toast. `NewProjectWays` compares with the projects listed when the command started,
  because main's `projects.changed` lists a new one before the command answers.
- **During setup** the settings get `from: 'setup'` and show **Go on with setup** ([screen-settings](screen-settings.md#the-way-back)).
- **From Spawn the person stays in Spawn**, so a half-written goal is not lost. The toast has **Set it up** and stays 10 s, over the
  Spawn dialog (`overDialog`; on a phone it lies under it, as the other toasts do). It docks the draft in the status bar
  (`useSpawnDock.dock`), then opens the list; while an agent is being started it does nothing.
- Only the dialog and setup do it. The orchestrator's own `projects.*` commands do not move the window; drive mode has
  [its own rules](orchestrator.md).

## On a phone

Under 700px ([phone](phone.md)) and by touch; at 1280px with a mouse nothing differs. The folder picker and the trust question
that follow are web mode's own ([web-mode](web-mode.md#dialogs-on-a-phone)).

- **One column** for all three tabs: Folder name stands under Location, and the location wraps instead of ending in an ellipsis.
- **The buttons stay in view** at the bottom of the dialog while the form scrolls, with a clone's progress above them (`Footer`,
  `above`). They are in the form, not in `Dialog`'s `footer`, because the desktop look keeps them there. Fields and messages have
  a scroll margin, so none stops behind them; an error, or Initialize git, is scrolled into view when it comes.
- **Your GitHub repositories** are finger-sized rows with the description under the name; the list takes up to 40% of the window.
- **No field takes the focus by touch**: the keyboard would cover the repositories. Addresses and names are not capitalized or
  corrected by the phone's keyboard.

## Rules (security)

- **SEC-08 extended.** `projects.initFolder` takes only a path picked this session (or a known
  project). `projects.create` / `projects.clone` take a `parent` that was picked or holds an open
  project, and a `name` that is one plain folder name (`folderNameProblem`: no separators, no `.`/`..`,
  no trailing dot or space, no Windows device names, no `-` start, and never `.git` in any spelling,
  including `GIT~1`). The target must not exist or be empty.
- **Clone URLs** (`cloneUrlProblem`, enforced by the `CloneUrl` schema in the IPC contract): https,
  http, git, ssh and `user@host:path` only. Refused: remote helpers (`ext::`, `fd::`, any `x::`), anything
  starting with `-`, whitespace or backslashes, `file://` and local paths (a compromised renderer must not
  copy an arbitrary local repository into a folder it can then read; local repositories use Open folder),
  and ssh users or hosts starting with `-`. The git runner also passes `protocol.ext.allow=never`.
- **No prompts, the user's credentials.** The clone runs with the runner's no-prompt env
  (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`): stored credentials, SSH keys and `gh auth setup-git`
  work; anything that would prompt fails fast with an explanation (`cloneFailureOf` → auth, not_found,
  network, exists, other; `cloneFailureMessage`). oIDE never asks for or stores a password.
- **Untrusted while cloning.** The clone runs `trust: 'untrusted'` (hooks off) and does not recurse
  submodules; the new project then asks for trust like any open, so its `.oide/setup`, permissions and
  MCP servers stay off until the user trusts it ([security](security.md)).
- **Cleanup.** A failed or cancelled clone or create removes the folder it made (`removeTree`), or for an
  empty folder that was already there, only what was put in it. Cancel ends git and its connection helper, so
  it works while the server does not answer ([git-worktrees](git-worktrees.md)). One clone runs at a time (`conflict`).
- **GitHub list** comes from the user's own `gh repo list` (never its token); the clone URL follows
  `gh config get git_protocol` (https by default, ssh when set). Without `gh` or a login the dialog shows
  a one-line hint instead of the list. Each opening of the Clone tab asks gh again
  after a no (`GhCli.refresh()`), so signing in and reopening it is enough.

## Telemetry

`project_added { method, source? }` and `project_add_failed { method, reason }`, observed in main from
the four commands ([telemetry](telemetry.md)). Never a path, URL, host or name.

## Tests

`packages/protocol/src/newProject.test.ts` (names, URLs, shorthand, contract),
`main/services/projects.test.ts` (without git, and after it was installed), `packages/git/test/clone.test.ts` (progress parser, failure kinds, a real local clone, `parseRepoList`),
`test/integration/new-project.test.ts` (the commands through the IPC router: picked locations, identity,
`.gitignore`, cleanup, trust, refused URLs, the GitHub list), `components/NewProjectDialog.test.tsx`
(the dialog, and where each way ends), `screens/Setup/steps/FirstProject.test.tsx` (the same on setup's page, and leaving during a clone), `screens/Spawn/Spawn.test.tsx` (the draft after a project is added from it), and the telemetry observer tests. On a phone: `e2e/phone-dialogs.spec.ts` (built web server, 390 and 360px, touch,
and 420px high for the keyboard): a folder three levels deep opened and trusted, a repository picked and cloned, a clone cancelled,
a repository created, each ending on the project's setup list.
