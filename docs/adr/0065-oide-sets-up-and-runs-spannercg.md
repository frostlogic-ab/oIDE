# ADR 0065: oIDE sets up and runs spannercg

- Status: accepted
- Date: 2026-12-22
- Departs from: the build brief, which knows no program that oIDE installs and runs for the person. Extends the built-in
  spannercg extension ([extensions](../wiki/pages/extensions.md)).

## Context
The spannercg extension starts a CLI the person installed and connected. The next cards make oIDE install it, run a local
database for it and give every worktree the project's index. Until now we only had upstream's README. This ADR settles
the open questions from [recordings](../wiki/raw/spannercg/README.md) of version **0.1.19** made on 2026-12-22: Windows 11,
plus the main runs on Linux in a container. File names below are in that folder. "Upstream" is
[cloudspannerecosystem/spannercg](https://github.com/cloudspannerecosystem/spannercg) at tag `v0.1.19`.

Three findings shape the rest:

- **A local index needs no database.** `index` without a connection writes `.spannercg/`, and `serve` answers from it
  (`local-index/index.txt`, `local-index/serve-worktree-path-main.txt`). A connected project with a local index still
  answers when the database is down (`spanner-omni/database-stopped-serve-worktree-path-main.txt`). The database only adds
  questions about other repos (`repo`, `spannercg_list_repos`) and sharing.
- **Exit code 0 does not mean published.** Several commands exit 0 after doing less than asked (table in 5).
- **Answers describe the main checkout**, not the agent's worktree (4).

## Decision

### 1. Install: a pinned private copy
- oIDE installs one pinned version in its own data folder from a `package.json` and `package-lock.json` committed in this
  repo: `npm ci --ignore-scripts`. Never `npm i -g`. The `spannercg.path` setting still overrides it.
- **`--ignore-scripts` works.** Every recording uses such an install (`install/npm-ci-ignore-scripts.txt`). One of the 214
  packages has an install script (`protobufjs`), and nothing recorded needed it. The install is about 230 MB.
- oIDE starts it as `node <install>/node_modules/@google-cloud/spannercg/dist/bin/codegraph.js`, not through the npm
  `.cmd` shim, as the recordings do.
- **Node.js too old** (22.15.1): the CLI prints "Unsupported Node.js version" and exits 1, `serve` included
  (`install/old-node-version.txt`, `old-node-serve.txt`), but `npm ci` only warns and exits 0
  (`install/npm-ci-old-node.txt`). So oIDE checks `node --version` against `^22.16.0 || >=24.0.0` first, and passes
  `--engine-strict`, which makes npm fail (`install/npm-ci-old-node-engine-strict.txt`).
- **No npm:** oIDE says Node.js is needed and links to nodejs.org; it does not install Node.js. *Not recorded.* Running
  the CLI on Electron's own Node.js is *unverified*.
- oIDE sets `SPANNERCG_NO_UPDATE_CHECK=1`: `serve` otherwise asks GitHub for a newer version, and ours is pinned
  ([update-check.ts](https://github.com/cloudspannerecosystem/spannercg/blob/v0.1.19/src/upgrade/update-check.ts)).

### 2. Spanner Omni: optional, and only after the person accepts its licence
The default setup is the local index alone. Spanner Omni is a separate choice, for questions across repos.

**Licence.** The text is the **"Spanner Omni License Terms"**:
<https://cloud.google.com/terms/spanner-omni-license-terms> (last modified April 22, 2026).
- Section 3.1 allows use "for the purposes of developing, testing, prototyping, staging, evaluating and demonstrating
  software programs".
- Section 3.2 forbids to "sell, resell, sublicense, transfer, or distribute any or all of the Software" and to offer it
  as a hosted or managed service.
- Section 3.4 restricts publishing benchmark results, so this repo holds no measured times or memory.
- Without a licence key it is the Developer edition, "for non-production and non-commercial workloads for personal use to
  prepare for commercial deployment" ([editions](https://docs.cloud.google.com/spanner-omni/editions-overview)).
- A "single server with four vCPUs or fewer" does not expire; a larger one expires after 90 days and then refuses writes
  (same page).

So oIDE never bundles or mirrors the image. Before the first download it shows the licence name, the link and the
"non-production and non-commercial" limit, and waits for a yes. Google's download pages do not name the terms for its own
registry, and the terms say they cover copies from "third-party marketplaces or repositories": **which text governs this
image is unverified**, as is whether indexing code at work counts as commercial. A person has to decide both before oIDE
ships this.

| Question | Answer | Source |
| --- | --- | --- |
| Image | `us-docker.pkg.dev/spanner-omni/images/spanner-omni:2026.r4-lts.1`, the version upstream names, pinned by digest `sha256:22ece4b7…59aef48`. Google's current version is 2026.r5. | `container/image.txt`, [upstream README](https://github.com/cloudspannerecosystem/spannercg/blob/v0.1.19/README.md#run-locally-with-spanner-omni-instead-of-cloud-spanner), [setup](https://docs.cloud.google.com/spanner-omni/setup) |
| Size | About 463 MB to download (amd64), 1.16 GB on disk. | `container/image-manifests.txt`, `container/image.txt` |
| Systems | Google lists Linux on x86-64 and macOS 14.7+ on M1 to M3. **Windows is not listed**; it worked here in Docker Desktop. The image also has an arm64 build. macOS *not recorded*. | [system requirements](https://docs.cloud.google.com/spanner-omni/system-requirements), `container/docker-version.txt` |
| Container programs | Docker Engine 24+ or Podman 3+, says Google. Docker Desktop is recorded; Podman is *unverified*, so oIDE supports Docker first. | same |
| Port | 15000 (gRPC, no sign-in, no TLS). The server listens only inside the container, so plain `-p` does not reach it. With `--listen-addresses 0.0.0.0` it does, without the host networking upstream asks for. | `container/run-plain-port-setup.txt`, `container/start-single-server-help.txt`, `spanner-omni/env-only-index.txt` |
| Data | A named volume at `/spanner`. Data survives stop and start. | `spanner-omni/clean-stop-repos-after-restart.txt` |
| Ready | The log line `Spanner is ready`, counted from this start. The image has no health check, so `docker ps` never says healthy. `spannercg setup` waits only once the port answers; before that it fails at once. | `container/ps.txt`, `spanner-omni/restarted-setup-right-after-start.txt` |
| Memory | Google recommends 4 GB per vCPU, so 16 GB for four (4 GB on macOS). It ran under an 8 GB limit here, with four-file repos only. | system requirements, `container/run-listen-all-own-network.txt` |

oIDE starts it like this (`container/run-listen-all-own-network.txt`), on a free port, never 15000, which the person's own
container may use:

```
docker run -d --name oide-spanner-omni --label <oide> --network <oide's own> --cpus=4 --memory=<limit> \
  -p 127.0.0.1:<free port>:15000 -v oide-spanner-omni:/spanner <image@digest> \
  start-single-server --listen-addresses 0.0.0.0
```

`127.0.0.1` keeps it off the local network, and an own Docker network keeps other containers away from a database without
sign-in. `--cpus=4` stays: more would make the free licence expire.

**Connection by environment only.** oIDE passes `SPANNERCG_SPANNER_BACKEND=omni` and `SPANNERCG_SPANNER_ENDPOINT=localhost:<port>`
to its own runs. `index`, `sync`, `repos` and `serve` all work with these alone; `setup` is not needed and no
`config.json` is written (`spanner-omni/env-only-*.txt`). oIDE never runs `setup` or `connect` for this, because they
overwrite the person's one machine-wide connection.

### 3. Lifetime: only oIDE's own container
- oIDE starts, stops and removes only the container with its name **and** label. Someone else's Spanner Omni is never touched.
- It starts when the extension is on, the person set Spanner Omni up in oIDE, and a project needs it. No Docker restart
  policy, so it does not come back without oIDE.
- It stops on quit and when the extension is turned off in the last project, with `docker stop -t 120`. **Docker's default
  of 10 seconds is too short**: the container is killed (exit 137) and the next start has to recover first; with 120 it
  exits 0 (`container/stop-with-default-grace-logs.txt`, `stop-with-long-grace-logs.txt`). Quit starts the command and
  does not wait for it.
- The volume is kept. Deleting it is a separate action the person confirms.

### 4. Worktrees: `serve --mcp --path <the project's main checkout>`
**`--path` is the one way oIDE passes the project.** The extension's MCP server becomes
`serve --mcp --path <main checkout>` for every agent, in a worktree or not.

| Server started in a worktree | Answer | Recording |
| --- | --- | --- |
| No option, git remote | No project loaded | `spanner-omni/serve-worktree-remote-plain.txt` |
| No option, no git remote | No project loaded | `spanner-omni/serve-worktree-no-remote-plain.txt` |
| `SPANNERCG_REGISTRY_REPO_ID`, or the database named in the environment | No project loaded: `serve` ignores both | `spanner-omni/serve-worktree-remote-repo-id-env.txt`, `…-database-env.txt` |
| `--path`, local index only | Works | `local-index/serve-worktree-path-main.txt`, `linux/serve-worktree-path-main-local.txt` |
| `--path`, connected, with and without a remote | Works | `spanner-omni/serve-worktree-remote-path-main.txt`, `serve-worktree-no-remote-path-main.txt` |
| `--path`, database only, no `spannercg.json` in the main checkout | No project loaded | `spanner-omni/serve-worktree-database-only-path-main.txt` |
| `--path`, database only, with `spannercg.json` there | Works | `spanner-omni/serve-worktree-database-only-path-main-with-spannercg-json.txt` |

- **What wins:** `--path` beat the working folder, the client's `rootUri`, its `roots`, and a `spannercg.json` in the
  worktree (`local-index/serve-worktree-path-main-rooturi-worktree.txt`, `…-roots-worktree.txt`,
  `spanner-omni/serve-worktree-with-spannercg-json-path-main.txt`). No option takes a `repoId`.
- **Git origin is not used.** Not even a second full clone with the same origin attached, with or without `--path`
  (`spanner-omni/serve-second-clone-plain.txt`, `serve-second-clone-path-self.txt`). It only suggests a name when `index`
  asks in a terminal.
- **Two clones** given one repo id: the second `index` is refused (`spanner-omni/index-second-clone-same-id.txt`). oIDE
  gives each project its own id and never derives it from the origin alone.
- **Paths are relative** (`src/charge.ts:4`) in explore, search, node, callers and files
  (`local-index/serve-worktree-path-main-all-tools.txt`), so they also fit the worktree.
- **The content is the main checkout's.** A function that exists only in the worktree is missing, yet the answer calls
  itself identical to Read and says "do not Read a file shown here". oIDE must tell agents in a worktree: the graph shows
  the main checkout; Read any file before editing it, and any file changed on this branch.

### 5. Sync and rebuild
- **`serve` already watches.** The first server of a project starts a detached daemon, shared by all its servers, that
  syncs edits in the main checkout, uncommitted ones included, into the **local** index
  (`local-index/serve-watches-main-checkout.txt`). It exits five minutes after the last client leaves (its log names the
  timeout). So oIDE needs no watcher of its own for the local index.
- **The daemon never publishes**, not even with the repo id in its environment (`spanner-omni/daemon-syncs-local-only.txt`,
  `database-after-daemon-sync.txt`). oIDE runs `sync` for that; it also sends what the daemon had already taken in
  (`sync-after-daemon-sync.txt`, `database-after-cli-sync.txt`).
- **`sync` includes uncommitted changes** (`local-index/sync-uncommitted-change.txt`), so a published graph can hold code
  that was never committed.
- **`sync` may run while `serve` reads** (`local-index/sync-while-serving.txt`).
- **Full rebuild.** Local index: `index`. Published graph: `drop-repo <id> --yes`, then `index`, because `index` alone
  refuses (`spanner-omni/index-again-refused.txt`). Agents cannot query the published graph in between.
  `index --no-local-state` publishes without touching `.spannercg/`, so it also works while the daemon runs
  (`index-rebuild-no-local-state-while-daemon-runs.txt`).
- **On Windows, stop the daemon first.** `index` and `uninit` fail while any server or the daemon has the index open, and
  `uninit` has by then already deleted `.spannercg/.gitignore` (`local-index/index-while-serving-cli.txt`,
  `uninit-force-while-daemon-runs.txt`). On Linux both succeed (`linux/`). `spannercg daemon` can only list without a
  terminal, so oIDE ends the process named in `~/.spannercg/run/<hash>/daemon.pid`, after checking that it is spannercg
  (`local-index/daemon-index-after-daemon-killed.txt`). Turning the daemon off does not help
  (`local-index/no-daemon-index-while-open-cli.txt`).

**Exit codes oIDE must not trust.** After each of these it checks the output, or `repos --json`:

| Command | What happened, with exit code 0 | Recording |
| --- | --- | --- |
| `index` | Connected, but no repo id: indexed locally only | `spanner-omni/index-not-bound.txt` |
| `sync` | No repo id: synced locally only, and says nothing about it | `spanner-omni/sync-uncommitted-without-repo-id.txt` |
| `sync` | Database down: "Could not update the remote codebase knowledge" | `spanner-omni/database-stopped-sync.txt` |
| `drop-repo` | Unknown id: reports success and creates an empty database | `spanner-omni/drop-repo-unknown.txt` |
| `connect` | No arguments, no terminal: did nothing | `commands/connect-no-arguments.txt` |
| `uninit` | No `--force`, no terminal: asked, and did nothing | `local-index/uninit-no-force.txt` |

`index` with the database down does exit 1 (`spanner-omni/database-stopped-index.txt`).

### 6. Files in the repo: none that git sees
- `index` writes `spannercg.json` only in a terminal, after its questions (`repoId`, `storeSource`;
  `spanner-omni/terminal-index-interactive.txt`). oIDE runs it without a terminal, so it is not written.
- To publish, oIDE sets `SPANNERCG_REGISTRY_REPO_ID` on `index` and `sync`. That publishes and leaves `spannercg.json`
  unwritten (`spanner-omni/index-repo-id-from-env.txt`). oIDE keeps the id in its own store.
- `.spannercg/` stays in the main checkout. Its own `.gitignore` does not hide itself, so git shows
  `?? .spannercg/.gitignore` (`local-index/git-status-not-git-ignored.txt`). oIDE adds `.spannercg/` to
  `.git/info/exclude`, never to the project's `.gitignore`.

## Rejected
- **`npm i -g`**: unknown version, PATH and admin rights.
- **Host networking**, upstream's recipe: an opt-in setting in Docker Desktop, and it always takes port 15000.
- **A `spannercg.json` in each worktree**: it attaches to the database and shows the worktree's own source
  (`spanner-omni/serve-worktree-with-spannercg-json.txt`), but needs a database and leaves an untracked file.
- **`--path` to a folder in oIDE's data that holds only a `spannercg.json`**: works with no file in the repo
  (`spanner-omni/serve-path-side-folder.txt`), but needs a database, a stored copy of the source and a `sync` per change.
- **An index per worktree**: the plan is one per project, and each would need its own indexing run and daemon.

## Consequences
- Agents get a graph without Docker, an account or a licence question. Spanner Omni can come later, or never.
- Answers in a worktree lag its branch. The hint in 4 is required, not optional.
- `--path` needs `.spannercg/`, or a `spannercg.json` with a `repoId`, in the main checkout. A project with neither keeps
  the server's "No project loaded" answer.
- Quitting oIDE leaves a daemon for up to five minutes, unless oIDE ends it.
- A new spannercg version means new recordings, because oIDE reads output that upstream does not promise to keep.
- **Still unverified:** macOS, Podman, Linux outside a container, Cloud Spanner (`connect` past its credentials check),
  a computer without npm, large repos, and the two licence questions in 2.

## Amendment (2026-12-23): `setup` for oIDE's own database, only where there is no connection
Section 2 said that oIDE passes the connection by environment and never runs `setup`, because `setup` overwrites the
person's one machine-wide connection. The card that built it asks for `setup`, and agents need it: their MCP server
gets its environment from the manifest, which cannot hold a port that is chosen on each computer.

- oIDE runs `spannercg setup --backend omni --endpoint localhost:<port>` only when the CLI has no connection, or when the
  one it has is oIDE's own. It looks again right before `setup`. Any other connection stays as it is, also a broken one.
- The port is 15010 when it is free, else any free port; still never 15000.
- oIDE uses `docker create` and `docker start` with the arguments above, so that a first start and a later one are the same step.
  The memory limit is 8 GB, as recorded.
- "A project needs it" is read as: the extension is on somewhere. oIDE refuses a Docker that is set to another computer.
- Removing it also deletes `config.json` while that still holds oIDE's connection.

## Second amendment (2026-12-23): projects are indexed without a question
- oIDE runs `index` by itself in every trusted project where the extension is on and that has no index. It publishes by itself only
  to a Spanner Omni on this computer: its own, or one the person connected at a loopback address. An SSH tunnel looks the
  same, and oIDE cannot tell. Into any other database nothing goes by itself.
- Each run that publishes is tied to that database by the environment (section 2), because the person can connect spannercg to Cloud
  Spanner while oIDE runs.
- **Set up spannercg** also offers Spanner Omni when no database is connected, with the licence question of section 2. After a no the
  project gets a local index.
- The repo id is at most 27 characters, because upstream cuts the database name after 30 (`defaultSpannerDatabaseId`, 0.1.19).
- `drop-repo` runs only for an id that oIDE chose, when `index` refuses because an earlier run had published more than oIDE saw.

## Third amendment (2026-12-23): oIDE's `sync` is the one thing that updates an index
Section 5 left the local index to the watcher of `serve`, and `sync` to publishing. That is two mechanisms for one change, and the
first stops five minutes after the last agent and never tells how it went. Agents now start `serve --mcp --no-watch --path …`, and
oIDE runs `spannercg sync` for every index.

- A running server sees what `sync` brought in, without a restart, and with `--no-watch` it takes in nothing by itself, also not
  when a client connects (`no-watch/serve-no-watch.txt`).
- **When:** 30 seconds after the last change in the main checkout, at most 5 minutes after the first; once after a start; after a failure
  1, 5, then every 30 minutes. The setting `spannercg.autoSync` turns it off, and then nothing updates the index.
- **Where to:** the local index always. Also a database on this computer when that has the project already, tied to it by the
  environment as in the second amendment. Else the repo id is empty, which keeps `sync` local too (`no-watch/sync-empty-repo-id.txt`).
  So nothing goes to Cloud Spanner, and a project without `.spannercg/`, which only reads a shared graph, is not synced.
- **The database is down:** the local index is still synced, because agents read that one; publishing waits.
- Indexes that oIDE did not make are synced too: before, the watcher of `serve` did that.
- **The price:** an agent that works in the main checkout itself sees its edits in the graph after half a minute to five minutes, not
  after seconds. The hint in section 4 says so.

## Fourth amendment (2026-12-23): rebuild and remove, when the person asks
- **Rebuild** is section 5's full rebuild: `index`, after `drop-repo <id> --yes` when the project is published on this computer.
- **Remove** is that `drop-repo`, then `uninit --force`. oIDE remembers it, so that the second amendment does not index the project again.
- Both ask first, and touch only what the question named. If the connection has changed by then, nothing runs.
- `drop-repo` still runs only for a graph that oIDE itself published, and that no other project uses. A repo's `spannercg.json` can name any
  graph, so its `repoId` alone is no reason to delete one. Never in a shared database.
- oIDE ends the background process of section 5 on every system, not only on Windows, so that agents do not go on with the old index. It finds
  it in `~/.spannercg/daemons/` and first connects to it: the process has to answer with that process id. Agents' servers go on without
  it (tried with 0.1.19 on Windows 11).
- The number of files and symbols is counted in `.spannercg/spannercg.db`, because no command prints them for one project.

## Fifth amendment (2026-12-23): Cloud Spanner from oIDE
Section 2 said that oIDE never runs `connect`, and the second amendment that nothing goes to Cloud Spanner. Both now happen, when the person asks.

- **`connect` runs on a click**, and a question comes first when it replaces another connection, also one the person made. The old
  database stays, and oIDE stops its own container while nothing uses it. From Cloud Spanner back to local `setup` runs after a question too.
- **oIDE writes `config.json` itself in one case.** `connect` 0.1.19 stops at "No active Google Cloud credentials" when `gcloud auth list` names no
  account. On Windows it never does: `connect` starts `gcloud` with `execFile`, which does not find `gcloud.cmd`
  (`cloud/connect-gcloud-cmd-with-account.txt`). When `repos`, tied to the instance by the environment, can read it (which is all that `connect` checks
  after that), oIDE saves what `connect` would have saved. Rejected: a `gcloud.exe` of our own on the PATH, and patching the CLI.
- **Publishing needs a yes per project and instance.** A project that is published already is only read, never indexed or synced. That is one
  with a `repoId` in its `spannercg.json`, or one whose git remote gives a name that `repos` has. `repos --json` gives no remote (0.1.19), so names are
  all there is to compare.
- **The id on a shared instance comes from the git remote**, not from oIDE's project id, so a second computer recognises it. Section 4 rejects
  the origin as an id because two clones on one computer would share one; here the second one reads, which is wanted.
- **Never `--store-source`:** `SPANNERCG_STORE_SOURCE=0` on every run there, because a repo's `spannercg.json` can turn it on.
- **Never `drop-repo` there.** A graph under an id that oIDE began to publish counts as published, and `sync` brings it up to date. That claim ends
  once the list of repos lacks the id, because a teammate's oIDE uses the same one.
- **Still unverified:** a real instance. Everything after the credentials check comes from upstream's code at 0.1.19 and from stand-ins.

## Sixth amendment (2026-12-25): local use without errors or offers about another database
- **A copy that a database on this computer refuses is not an error.** `sync` ends with exit code 0 and "your local copy is fine", and the
  project's agents read that local index. The status stays "Up to date" and its detail says why the copy is older. Before, it said "Out of date".
- **Why it happened:** 0.1.19 adds to `push_dirty_deleted` on syncs, never clears it, and copies it into a column of 2,621,440 characters. Only
  `index` starts it anew, so the status offers a rebuild. Rejected: clearing it in spannercg's own file (its format is upstream's), and
  rebuilding without a question.
- **Connect to Cloud Spanner is offered only once a cloud setting is filled in.** That tells enough, so there is no "local only" setting.
