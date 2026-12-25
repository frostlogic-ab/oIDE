# spannercg (built-in, off by default)

Gives oIDE agents [SpannerCG](https://github.com/cloudspannerecosystem/spannercg): an index of a project's code that answers "how does
X work" with the verbatim source, the call paths and the blast radius in one tool call. With a database (local Spanner Omni, or a team's Google
Cloud Spanner) agents can also ask about other repos, cloned or not.

oIDE does the whole setup in its own window: it installs the program, indexes the projects, keeps the indexes up to date and, for those who want one, runs or
connects a database. Doing it [from a terminal](#from-a-terminal-instead) is the alternative. The short version for users is
[SpannerCG in the user guide](../../docs/site/guide/spannercg.md).

## Set up from oIDE

1. In **Marketplace**, choose **spannercg** and tick the project under **Enabled for**. The extension ships turned off
   (`oide.defaultEnabled: false`). The project has to be trusted.
2. Accept the install. If you have a `spannercg` already, oIDE uses that and does not ask.
3. **Settings › Extensions** shows the install and then the project: "Indexing…", then "Indexed".

New agents in the project now have the index, and it stays current. No terminal, account, Docker or database is needed for this. A database is
optional: [Local Spanner Omni](#local-spanner-omni-optional), which has a licence of its own, or [Cloud Spanner](#cloud-spanner-optional).

### The program

oIDE looks for a CLI that answers `--version`, in this order: the
`spannercg.path` setting, `spannercg` on PATH, oIDE's own copy. **A CLI you installed is used as it is**, never updated or
changed, and a path you set is never overwritten, also when it does not start (the status then says so).

If there is none, oIDE asks once, naming the version, the source, the folder and the size (about 230 MB). Nothing is
downloaded or started for the install before you accept. Then (`dist/install.js`, ADR 0065):

1. It checks that `node` is `^22.16.0 || >=24.0.0` and that `npm` is there. oIDE does not install Node.js.
2. Your npm runs `npm ci --ignore-scripts --engine-strict` on the pinned `dist/cli/package.json` and
   `package-lock.json`, so npm checks the checksum of every package and no install script runs.
3. The install happens in a temporary folder, is started once with `--version`, and is then renamed to
   `cli/<version>` in the extension's own data folder. An interrupted install leaves nothing that looks usable.
4. `spannercg.path` is set to that copy's launcher, `bin/spannercg` (`.cmd` on Windows), so new agents start it. The
   launcher runs `node` on the CLI's own entry file and turns off its update check.

The status in Settings › Extensions shows progress and the result. After **Cancel** it shows "spannercg is not installed"
with **Install**, and oIDE does not ask again by itself. A failure says what is wrong in one line (no Node.js or npm,
Node.js too old, no connection, disk full, blocked by a policy) with **Retry**, which does not ask again for a version you
accepted. When a newer oIDE pins a newer version, it asks once to update its own copy; until then agents keep the old one.

### Projects are indexed by themselves

Once the CLI is there and the question of a database is settled (none, or one that runs), oIDE indexes every trusted project
where the extension is on and that has no index: one project at a time, also a project that is added, trusted or turned on
later. Host code: `dist/projects.js`. It runs in the project's main checkout, never in an agent's worktree.

| spannercg's connection | What oIDE does by itself |
| --- | --- |
| None | `spannercg index`: a local index in `.spannercg/`. Nothing leaves the project. |
| Spanner Omni on this computer, oIDE's or your own (`localhost`) | The same, and it publishes the project there as `<name>-<10 characters>`, through `SPANNERCG_REGISTRY_REPO_ID`. An index that oIDE made before there was a database is published too, with `index --no-local-state`. |
| Cloud Spanner | Nothing, until you choose **Publish to Cloud Spanner** for that project (see [Cloud Spanner](#cloud-spanner-optional)). **Index on this computer** publishes nothing. |
| Another shared database | Nothing. The project's status offers **Index on this computer**, which publishes nothing. |

- **An index that is already there is not made again:** a `.spannercg/` folder, or a `spannercg.json` with a `repoId`. If the connected
  database does not have the `repoId`, the status says so and offers **Index again**. For a `.spannercg/` that oIDE did not make
  there is no way to tell which database it was published to, so oIDE says only that it did not make it.
- **You connect spannercg to something else while oIDE runs** (`spannercg connect`): oIDE looks at the connection again before
  each project it publishes, and ties the run itself to the address of the local database. So nothing goes to Cloud Spanner by accident.
- **Untrusted project:** "Trust this project to index it". Nothing runs in it.
- **Status** of each project, in Settings › Extensions and as an icon in the Projects sidebar: waiting, indexing (**Cancel**),
  indexed with the time, or failed with spannercg's own words (**Retry**). oIDE does not retry by itself, except when the setup
  is ready anew, for example after a restart.
- **Cancel** ends spannercg and everything it started, and deletes the unfinished `.spannercg/` that this run made. The
  project is not indexed by itself after that; choose **Index now**.
- **Cut short** (oIDE quit, the extension turned off, the project removed): the job ends, and is done again next time.
  `projects.json` in the extension's data folder keeps which indexes were finished.
- **After a publish that was cut short** spannercg refuses for up to 90 seconds; oIDE waits. If the project had arrived in the
  database after all, oIDE first drops that entry, only under an id it chose itself, never one from `spannercg.json`.
- **Files:** `.spannercg/` is added to `.git/info/exclude`, so git does not show it. If spannercg leaves a new
  `spannercg.json`, the status says so until the file is in git; oIDE never commits it.
- **Done means checked:** the local index has to be there, and a published project has to be in `spannercg repos`. If that list cannot
  be read, the status says that publishing could not be confirmed.
- **Windows:** `index` cannot rebuild `.spannercg/` while an agent's server has it open. The status then shows that error; end
  the agents of the project, wait five minutes, and choose Retry. (**Rebuild** and **Remove** on the project's menu end spannercg's
  background process themselves.)

### Indexes are kept up to date

oIDE runs `spannercg sync` in the main checkout of every trusted project that has a `.spannercg/`, also one that oIDE did not make
(`dist/sync.js` decides when, `dist/projects.js` runs it, in the same queue as the indexing).

- **When:** once the project's files have been quiet for 30 seconds, but at most 5 minutes after the first change. A pull or a landed
  branch changes files too. Changes during a sync lead to one more. It also syncs once after oIDE starts, for what changed meanwhile.
- **Not** for work in an agent's worktree until that lands, and not for changes to `.spannercg/` or `spannercg.json` alone.
- **Where to:** the local index, and a database on this computer that has the project already. To Cloud Spanner only a project that you
  published from this computer. A project without `.spannercg/`, which only reads a shared graph, is never synced.
- **Uncommitted changes** are in the index too.
- **Status:** "Syncing…", then "Up to date, last sync" with the time. No message pops up for it.
- **Sync spannercg now** on the project's menu does not wait, also with automatic sync off or after an error. A sync that you cancel, or a
  retry, does not start again before the next change.
- **When it fails** agents keep the older index. The status says "Out of date since", with spannercg's own words and **Retry**. oIDE tries
  again by itself after 1 minute, then 5, then every 30.
- **The database is not running:** the local index is synced all the same. The status says that the database is not running, and it
  gets the changes once it is back. For your own Spanner Omni on this computer oIDE looks every 30 seconds whether its port answers; when
  oIDE's own could not start, its status says why.
- **The database on this computer does not take the changes:** the project stays "Up to date", because its agents read the local index. The
  detail says why the copy is older, with **Retry**. When a value is too large for the database, a retry never helps (spannercg 0.1.19 keeps a list,
  `push_dirty_deleted`, that only `index` starts anew), so the button is **Rebuild index…**.
- **Turn it off** with `spannercg.autoSync` in Settings › Extensions. Nothing then updates the index, because oIDE starts the agents'
  server with `--no-watch`.

### The project's right-click menu

Where the extension is on, a project's menu in the Projects sidebar shows what fits its state (`dist/menu.js`, `dist/host.js`; the
state comes from `menuState` in `dist/projects.js`):

| State | Items |
| --- | --- |
| No index (`none`), also when `spannercg.json` names a graph that cannot be read here | Set up spannercg |
| A job waits or runs, a sync too (`busy`) | Cancel spannercg job, spannercg status |
| Has an index, also one you made yourself (`ready`) | Sync spannercg now, Rebuild spannercg index…, spannercg status, Remove spannercg index… |
| The setup never finished, or was cancelled (`failed`) | Set up spannercg, spannercg status |
| No index, but the connected database has the project's graph: the one `spannercg.json` names, or one a teammate published (`shared`) | spannercg status |

A sync or rebuild that failed leaves the project `ready`. Each item looks at the project again before it does anything.

- **spannercg status** opens Settings › Extensions at spannercg. The project's line shows the last sync, the number of files and symbols, the
  database in use, and the last error.
- **Rebuild spannercg index…** asks first. It runs `spannercg index` on the whole project. If oIDE published the project to a Spanner Omni on
  this computer, it runs `drop-repo` before that and publishes again. Agents may get no or incomplete answers from spannercg meanwhile. When a
  rebuild does not finish, the status says that the index may lack files, and the next sync brings them in. After that sync the failed rebuild
  is still there as the last error.
- **Remove spannercg index…** asks first, and names the project and what is deleted. It ends the project's running job, drops the project's
  graph from Spanner Omni on this computer, and runs `spannercg uninit --force`. It never deletes `spannercg.json`. oIDE does not index the project by
  itself after that, also not after a restart; **Set up spannercg** does. Where agents then read a graph from the database instead, the dialog
  says so, and the project's status offers **Index on this computer**.
- **What oIDE never deletes:** a graph in Cloud Spanner or on another computer, a graph that another project uses too, and a graph that oIDE
  did not publish for this project (a `spannercg.json` can name any graph). The dialog says so. Use `spannercg drop-repo` for those.
- When the database that the project may be in is not running, Rebuild and Remove do nothing and say so. The same when spannercg was connected to
  something else while the question was open.

#### Set up spannercg

**Set up spannercg** (`spannercg.setupProject`, `dist/host.js`) starts whatever is missing and answers at once; the rest shows as the project's status:

1. No CLI: the install, which asks first.
2. No database: **Use local Spanner Omni**, which asks about the licence first. After Cancel, or without Docker, the project still
   gets its local index.
3. No index: the project joins the queue.

An index that is there is left as it is, but a missing CLI or database is still started. In an untrusted project nothing starts.
Without a CLI that starts, an indexed project says so, because agents cannot use the index.

### Local Spanner Omni (optional)

When the CLI is there and this computer has no connection, or one to Cloud Spanner, the status in Settings › Extensions offers **Use
local Spanner Omni**. It needs [Docker](https://docs.docker.com/get-started/get-docker/), which oIDE does not install. **A connection you
made yourself is used as it is**; oIDE then starts no Docker, and changes the connection only after a question, also when the database cannot be reached.

oIDE first asks. The question names the licence and its address, says that Spanner Omni may not be used in production or
for commercial purposes, and gives the download (about 463 MB), disk (about 1.2 GB plus indexes) and memory (up to 8 GB).
Nothing is downloaded before you accept. oIDE keeps which licence version and image you accepted, and when, in `omni.json`
in the extension's own data folder, and asks again when either changes. **Read the licence** opens it. Then (`dist/omni.js`):

1. It downloads the image, pinned by digest, unless it is already there.
2. It makes a network, a volume and a container, all named `oide-spanner-omni` and labelled `dev.oide.app=spanner-omni`. The
   port is published on `127.0.0.1` only: 15010, or a free one when that is taken.
3. It waits for `Spanner is ready` in the container's log, at most five minutes.
4. It runs `spannercg setup --backend omni --endpoint localhost:<port>`, so your agents and your terminal use it too.

From then on the container starts with oIDE, as long as the extension is on, and stops when oIDE closes or the extension is
turned off everywhere. oIDE gives it two minutes to stop and does not wait for that. Only containers, volumes and networks
with oIDE's label are ever started, stopped or removed; something else with that name is reported and left alone.

When something is wrong the status says so in one line, with a button: Docker missing (**Get Docker**), not running, set to
another computer or to Windows containers; the download failed; not ready in time; stopped by something else. A container
that crashes is started again three times, after 5, 20 and 60 seconds, and then stays stopped until you choose **Start again**.

**Remove local Spanner Omni** asks first, because every index stored in it is lost. It deletes the container, volume and
network, the image if oIDE downloaded it, and spannercg's connection if it is still the one oIDE made. The `.spannercg/`
folders in your projects stay.

### Cloud Spanner (optional)

A team's graph on Google Cloud (`dist/cloud.js`). oIDE does not create the instance, because it costs money: the platform team does that
with upstream's guide, [Onboard repos as the platform team](https://github.com/cloudspannerecosystem/spannercg#onboard-repos-as-the-platform-team).

1. Fill in `spannercg.cloudProject` and `spannercg.cloudInstance` in Settings › Extensions, and `spannercg.registryDatabase` only when your
   team does not use `codegraph-registry`. oIDE checks their format before any program starts; a value with a space, a quote or
   another character that a shell reads is refused.
2. Choose **Connect to Cloud Spanner** in the status. It appears within seconds once one of the first two is filled in; while both are
   empty, oIDE says nothing about Cloud Spanner. When one is missing it opens the settings and says which. It needs the
   [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) (`gcloud`), which oIDE does not install.
3. oIDE runs `spannercg connect --project … --instance … --registry-db …`. When the Google sign-in is missing or has expired, it asks, and
   then starts `gcloud auth application-default login`, which signs you in through your browser. **Cancel** ends that.

**Connecting publishes nothing.** oIDE never reads, stores or logs Google credentials: `gcloud` keeps them and spannercg uses them. Tokens and
account names are taken out of every error text before it is shown or logged (`redact` in `dist/spannercg.js`).

Each project is then in one of two uses:

- **Read:** the project is published already. Its `spannercg.json` names a `repoId` that the instance has, or `spannercg repos` has the
  repo under the name that its git remote `origin` gives (`owner/repo`, or oIDE's own name for it, see the end of this section). Its state is `shared`: agents can
  use it at once, and oIDE never indexes or syncs it. Without a `spannercg.json` agents have to pass the name as `repo`; they find
  it with `spannercg_list_repos`. A project whose `spannercg.json` has a `repoId` is always the team's: oIDE does not publish it.
- **Publish from this computer:** **Publish to Cloud Spanner** in the status of a project that is not there yet. It asks for that project,
  and names the instance and what is uploaded: file paths, names, signatures, doc comments and calls, for uncommitted changes too, but
  not the text of the files (`SPANNERCG_STORE_SOURCE=0`, which wins over a `storeSource` in the repo). After a yes oIDE indexes and syncs the
  project there as it does with a local database. The yes is for this project and this instance; it is kept in
  `published.json` in the extension's data folder. **Remove spannercg index…** and cancelling the first publish end it.

The name is `<repo>-<10 characters>`, made from the git remote, so a teammate's oIDE recognises it and only reads. When a publish
fails or is cancelled and a teammate publishes the project first, it is theirs: the yes ends, and this computer reads it too. A repo
without a remote gets a name of its own on each computer. oIDE deletes nothing in Cloud Spanner; use `spannercg drop-repo`.

**Changing between local and Cloud** asks first, and says what is used now and then. The old database is kept; oIDE stops its own
Spanner Omni container while it is not used. The status lists the projects that are not in the connected database. Indexes in
`.spannercg/` stay usable and are still synced. When you had a Spanner Omni of your own, **Use local Spanner Omni** goes back to that one if
it runs. The connection is one per computer, so your terminal uses it too.

| The status says | What to do |
| --- | --- |
| Sign in to Google Cloud: … missing or has expired | **Sign in to Google Cloud** |
| … needs the Google Cloud CLI (gcloud) | **Get the Google Cloud CLI**, then Try again |
| Your Google account has no permission to read | Ask for `roles/spanner.databaseReader` on the instance |
| … no permission to publish | Ask for `roles/spanner.databaseUser`; a project's first publish makes a database, which needs `roles/spanner.databaseAdmin` |
| There is no Cloud Spanner instance … | Correct the two settings and choose **Connect to another instance** (**Try again** after a failed Connect), or **How to set up an instance** |
| spannercg is not set up on Cloud Spanner instance … | The instance has no registry database: the platform team runs `spannercg setup` |
| Google Cloud cannot be reached | Check the connection, VPN or proxy |

**Windows, and an application-default sign-in alone:** `spannercg connect` 0.1.19 first asks `gcloud auth list` for an account. On
Windows it cannot start `gcloud` at all, because that is a `.cmd` there, and says "No active Google Cloud credentials" to everyone. When
`spannercg repos` can read the instance all the same, oIDE saves the connection itself, in the same file and form as `connect`
([recordings](../../docs/wiki/raw/spannercg/cloud/)).

### Remove everything

While the extension is still on: **Remove spannercg index…** on each project's menu, then **Remove local Spanner Omni** in Settings ›
Extensions if you use it. Then untick the projects in Marketplace. oIDE's copy of the program stays in the extension's data folder
(`extension-data/oide_ext-spannercg-…` in oIDE's app data folder); delete that folder while oIDE is closed. The line `.spannercg/` in
`.git/info/exclude` stays too, and so does what you published to Cloud Spanner.

## From a terminal instead

For those who prefer it, and for platform teams that publish repos for others. oIDE uses what it finds: a program on PATH, a connection, an index.

### Install the program

`npm i -g @google-cloud/spannercg` (Node.js `^22.16.0 || >=24.0.0`), and leave `spannercg.path` empty, or set it to your program. oIDE never updates it.

### Connect this machine (once, optional)

A project with a local index works without any connection. Connecting adds questions about other
repos and a graph shared with a team.

Two roles use spannercg. An **engineer** reads a graph the platform team published; a **platform
team** publishes graphs. Both connect the machine first; the result is saved to
`~/.config/spannercg/config.json`, on Windows `%APPDATA%\spannercg\config.json` (cloud coordinates only, never
credentials), which the MCP server reloads on its next tool call.

- Engineer, shared Cloud Spanner instance (needs `roles/spanner.databaseReader` on the instance):

  ```bash
  gcloud auth application-default login
  spannercg connect                                  # asks for project, instance, registry database
  spannercg connect --project <id> --instance <id>   # non-interactive; --registry-db <name> only if not codegraph-registry
  ```

- Platform team, provisioning the shared instance: `gcloud auth application-default login`, then
  `spannercg setup` (`--provision` creates or verifies a Spanner Enterprise instance).
- Local Spanner Omni, no Google Cloud project: **Use local Spanner Omni** in Settings › Extensions, or your own
  container from the upstream README and then `spannercg setup --backend omni` (`--endpoint localhost:15001` for another
  port). Spanner Omni has its own licence, for non-production and non-commercial use: read the
  [Spanner Omni License Terms](https://cloud.google.com/terms/spanner-omni-license-terms) and the
  [editions overview](https://docs.cloud.google.com/spanner-omni/editions-overview) first.

Without a terminal, `spannercg connect` with no arguments does nothing and still exits 0.

`spannercg connect` and `spannercg setup` end by offering to add the server to your coding agents
(`spannercg install`). You do not need that for oIDE agents: this extension adds the server to them.

### Index a project

- **Engineer:** nothing. A repo the platform team onboarded carries a committed `spannercg.json`
  with its `repoId`; the server attaches to it automatically. The git origin alone is not enough: a clone
  without `spannercg.json` or `.spannercg/` gets "No SpannerCG project is loaded".
- **Platform team, per repo** (run in the repo):

  | Command | What it does | Files it writes |
  | --- | --- | --- |
  | `spannercg census` (`--yes` in CI) | Classifies the repo's files and recommends exclude patterns (test fixtures, generated code). | `spannercg.json` (exclude patterns) |
  | `spannercg index [--scip <file>...]` | Builds the graph and publishes it to the instance. `--scip` takes SCIP artifacts from your CI build for compiler-exact references. `--store-source` stores verbatim source so agents can read repos they have not cloned. | A local `.spannercg/` index folder unless `--no-local-state`. `spannercg.json` (`repoId` and `storeSource`: commit it) only in a terminal, after you answer its questions |
  | `spannercg sync` | Sends only the changed files, uncommitted changes included. oIDE runs it by itself. | `.spannercg/` |
  | `spannercg uninit` | Removes spannercg from the project (`--force` without a terminal). | deletes `.spannercg/` |

  `spannercg.json` holds only the repo id and corpus settings, never a project, instance or database
  name. `spannercg repos` lists what the instance serves; `spannercg drop-repo <repoId>` deletes a
  repo's graph.

  - **No `repoId`** (no `spannercg.json`, and `SPANNERCG_REGISTRY_REPO_ID` not set): `index` and `sync` work on the local
    index only and exit 0, also on a connected machine.
  - **Rebuild:** `spannercg index` rebuilds a local index, but refuses a published one: `spannercg drop-repo <repoId>`
    first.
  - **Windows:** `index` and `uninit` fail while an agent's server is open, and for up to five minutes after, because a
    background process keeps the index open.

### Ask the index

The CLI offers the same queries as the MCP tools: `spannercg explore "<names or
question>"`, `spannercg query <name>`, `spannercg node`, `spannercg callers`, `spannercg callees`,
`spannercg impact`, `spannercg files`, `spannercg affected`, `spannercg repos`.

## What agents get

The MCP server the upstream installer configures for Claude Code plus the project, which this extension declares as
`oide.mcpServers.spannercg` (with the command taken from the `spannercg.path` setting):

```json
{ "command": "spannercg", "args": ["serve", "--mcp", "--no-watch", "--path", "<the project's main checkout>"] }
```

Upstream's own config has no `--path`: the server then uses the nearest `.spannercg/` or `spannercg.json` in its working
folder or above it, and an agent's worktree has no `.spannercg/`. So this extension passes the project's main checkout
(`${project.path}` in the manifest, ADR 0065). `--path` is the only way upstream takes it; there is no environment
variable for it. **All agents of a project share its one index**, with or without a git remote. A project with neither
`.spannercg/` nor a `spannercg.json` with a `repoId` in its main checkout answers "No SpannerCG project is loaded".

The index shows the main checkout, never an agent's own edits or its branch's commits. The extension says so at the
top of each agent's system prompt (the manifest's `instructions`): call `spannercg_explore` before the first search or read, and
read a file in your own folder right before you edit it. An agent gets this text only when the project's index is ready (state
`ready` or `shared`) and `spannercg_explore` is on, so not while a sync waits or runs. Autopilot also asks for it in the goal of
each agent it starts from a card, under the same conditions. The tools return paths relative to the project, so they fit the agent's worktree.

The first server of a project starts a background process that all its servers share. By itself it would also watch the
project and update the local index, but never publish. oIDE's sync does both, so `--no-watch` turns that off (ADR 0065, third amendment).

For a shared Cloud Spanner instance, Google credentials come from Application Default Credentials
in your home folder (`gcloud auth application-default login`). oIDE builds each agent's environment
from an allow-list, so `GOOGLE_APPLICATION_CREDENTIALS` is not passed to the server.

Tools, as Claude Code names them `mcp__spannercg__<tool>`. Upstream marks **every** tool read-only
(`readOnlyHint: true`, `destructiveHint: false`): they only query the published graph, and indexing is
a CLI command that oIDE or a person runs, never an agent. So every tool is labelled `read` here and none asks first; the
server has no tool that writes or runs DDL or DML.

| Tool | Risk | What it does |
| --- | --- | --- |
| `spannercg_explore` | read | Primary tool: verbatim source of the symbols relevant to a question or a list of names, grouped by file, plus the call paths among them. |
| `spannercg_list_repos` | read | Repos indexed on the shared instance; pass one as `repo` to any tool. |
| `spannercg_search` | read | Symbol search by name; locations only. |
| `spannercg_callers` | read | Functions that call a symbol. |
| `spannercg_callees` | read | Functions a symbol calls. |
| `spannercg_impact` | read | Symbols affected by changing a symbol. |
| `spannercg_node` | read | One file with line numbers (like Read), or one symbol's source and caller/callee trail. |
| `spannercg_status` | read | Index health (files, nodes, edges). |
| `spannercg_files` | read | Indexed file tree with language and symbol counts. |

By default the server lists only `spannercg_explore`, plus `spannercg_list_repos` when the machine is
connected to a shared instance; upstream found one explore call answers best. The others appear only
when the `SPANNERCG_MCP_TOOLS` environment variable names them (for example
`explore,node,search,callers`). This extension declares all nine so that each has a risk label and can
be turned off per tool in Marketplace; declaring a tool the server does not list does not make it
appear.

## Settings and capabilities

- `spannercg.path` (default `spannercg`, found on PATH; the install sets it to oIDE's own copy): path to the spannercg program. oIDE
  runs the CLI from it, and agents start the MCP server with it (the
  manifest's `"command": "${setting:spannercg.path}"`), so set it in Settings › Extensions when the
  CLI is not on PATH (a program name or an absolute path; oIDE asks you to confirm a new program);
  new agents pick up the change.
- `spannercg.autoSync` (on by default): keep the indexes up to date. oIDE reads it before each sync; turned on again, the next
  change in a project brings in everything that was missed.
- `spannercg.cloudProject`, `spannercg.cloudInstance` and `spannercg.registryDatabase` (all empty by default): the Cloud Spanner that
  **Connect to Cloud Spanner** uses. The button is shown only once the project or
  the instance is filled in. Changing them changes nothing until you choose it.
- Capabilities: `spawn` (the `spannercg` program, `node` and `npm` for the install, `docker` for Spanner Omni, `gcloud` for the Google
  sign-in, and `git`), network
  `spanner.googleapis.com` and `oauth2.googleapis.com` (Cloud Spanner and Google sign-in tokens), `us-docker.pkg.dev` (the
  Spanner Omni image, which Docker downloads) and `localhost` (Spanner Omni: 15010 for oIDE's, 15000 by default for your own).

## For maintainers

- **Why it works this way:** [ADR 0065](../../docs/adr/0065-oide-sets-up-and-runs-spannercg.md). Host code by part: the wiki's
  [extensions](../../docs/wiki/pages/extensions.md#the-spannercg-install) page.
- **Sources:** everything here comes from [recordings](../../docs/wiki/raw/spannercg/README.md) of version **0.1.19** (2026-12-22) and
  from the upstream repository at the same version (read on 2026-12-21); where they differ, the recordings win:
  [README.md](https://github.com/cloudspannerecosystem/spannercg/blob/main/README.md),
  [using-spannercg.md](https://github.com/cloudspannerecosystem/spannercg/blob/main/using-spannercg.md),
  [src/bin/codegraph.ts](https://github.com/cloudspannerecosystem/spannercg/blob/main/src/bin/codegraph.ts) (the CLI),
  [src/mcp/tools.ts](https://github.com/cloudspannerecosystem/spannercg/blob/main/src/mcp/tools.ts) (the MCP tools),
  [src/installer/targets/shared.ts](https://github.com/cloudspannerecosystem/spannercg/blob/main/src/installer/targets/shared.ts) (the MCP config it writes for agents) and
  [plugin/skills/](https://github.com/cloudspannerecosystem/spannercg/tree/main/plugin/skills).
- **New pinned version:** change it in `dist/cli/package.json`, run
  `npm install --package-lock-only --ignore-scripts` in that folder, and make new recordings (ADR 0065).
- **New image or licence version:** change `IMAGE` or `LICENCE` in `dist/omni.js`; everyone is asked again.
- **The whole path in the real app:** `e2e/spannercg.spec.ts` in `apps/desktop`, with stand-ins that replay the recordings. By hand, with your own
  programs: `e2e/spannercg-omni-real.spec.ts` (Docker), `e2e/spannercg-menu-real.spec.ts` and `e2e/spannercg-worktree-real.spec.ts`.
