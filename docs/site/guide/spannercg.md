# SpannerCG: a code index for your agents

[SpannerCG](https://github.com/cloudspannerecosystem/spannercg) is an open-source program that indexes a
project's code: which functions and classes there are, where, and what calls what. Agents ask it "how does
this work" and get the source and the calls in one answer, instead of searching and reading file after file.

oIDE ships an extension for it, **turned off**. Turned on, oIDE installs the program, indexes your project and
keeps the index up to date. You need no terminal, no account and no database for that.

## Turn it on

You need [Node.js](https://nodejs.org/) 22.16 or later (not 23), and a project that you
[trust](/guide/security-model#workspace-trust).

1. Open **Marketplace**, choose **spannercg** under Agent tools, and tick your project under **Enabled for**.
2. oIDE asks whether it may install the program, and says what, from where, to which folder and how big. Choose
   **Install**. If you already have `spannercg`, oIDE uses yours and asks nothing.
3. Open **Settings › Extensions**. Under **spannercg** you see the install, then your project: "Indexing…", then
   "Indexed" with the time. A large project takes longer; agents can work meanwhile.

That is all: every agent you start in that project from now on can use the index. An agent that already
runs does not get it.

If you chose **Cancel**, nothing was downloaded. **Install** in Settings › Extensions asks again.

## What agents see

All agents of a project share one index, of the project's **main checkout**. An agent in its own worktree does
not find its own edits or its branch's commits there. oIDE tells each agent so, and to read a file before it
edits it. SpannerCG's tools only read.

oIDE updates the index by itself: half a minute after the last change in the main checkout, at the latest five
minutes after the first one, and once after oIDE starts. Changes that you have not committed are included. To
stop that, turn off `spannercg.autoSync` in Settings › Extensions.

## The project's menu

Right-click a project in the Projects sidebar on the [Wall](/guide/screens/wall). What you see depends on the project:

| Item | What it does | Shown when |
| --- | --- | --- |
| **Set up spannercg** | Starts whatever is missing: the program, the index, and the [local database](#a-database-on-this-computer), each after its own question. After Cancel for the database the project still gets its index. | There is no index, or the setup did not finish |
| **Cancel spannercg job** | Stops the indexing or sync that waits or runs | A job waits or runs |
| **Sync spannercg now** | Brings the index up to date without waiting | There is an index |
| **Rebuild spannercg index…** | Asks, then indexes the whole project again. Agents may get incomplete answers meanwhile. | There is an index |
| **spannercg status** | Opens Settings › Extensions: last sync, number of files and symbols, database, last error | Always, except before the first setup |
| **Remove spannercg index…** | Asks, then deletes this project's index. oIDE does not make it again by itself. | There is an index |

## Local or Cloud

An index in the project's own folder is enough for agents to understand that project. A database adds one
thing: agents can also ask about your **other** indexed projects. You choose in Settings › Extensions.

| | No database (default) | Local Spanner Omni | Cloud Spanner |
| --- | --- | --- | --- |
| Agents can ask about | The project they work in | Every project you indexed on this computer | Every project your team published |
| You need | Node.js | [Docker](https://docs.docker.com/get-started/get-docker/) | A Spanner instance that your team set up, a Google account with access, and the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) |
| Your code index | Stays on this computer | Stays on this computer | Uploaded, only for projects you **Publish** |
| Licence and cost | Open source | [Non-production and non-commercial use only](#the-spanner-omni-licence) | Google Cloud bills your team |

### A database on this computer

Choose **Use local Spanner Omni**. oIDE first shows the licence, the download and what it uses, and downloads
nothing before you choose **Accept and download**. Then it runs Google's Spanner Omni in your Docker, reachable from this
computer only, and puts your indexed projects in it. It starts with oIDE and stops when oIDE closes.

Google supports Spanner Omni on Linux (x86-64) and on Macs with an M1 to M3 chip (macOS 14.7 or later). Windows is not
on [Google's list](https://docs.cloud.google.com/spanner-omni/system-requirements); we tried it there with Docker Desktop, and it worked.

### The Spanner Omni licence

::: warning Not for production or commercial use
Spanner Omni is Google's software, not part of oIDE, and not open source. The free edition that oIDE runs is **for
non-production and non-commercial use only**. You accept the
[Spanner Omni License Terms](https://cloud.google.com/terms/spanner-omni-license-terms) when you choose **Accept and download**.
:::

- The terms allow developing, testing, prototyping, evaluating and demonstrating software. They forbid selling or passing on
  Spanner Omni, offering it as a service, and limit publishing benchmark results.
- Google describes the free edition as "for non-production and non-commercial workloads for personal use to prepare for commercial
  deployment" ([editions](https://docs.cloud.google.com/spanner-omni/editions-overview)).
- Whether indexing code **at work** is allowed is not something oIDE can tell you. Read the terms, or ask whoever decides on
  licences, first. The index without a database does not use Spanner Omni at all.

### Your team's Cloud Spanner

oIDE does not create an instance, because it costs money. Your platform team does, with
[SpannerCG's guide](https://github.com/cloudspannerecosystem/spannercg#onboard-repos-as-the-platform-team).

1. In Settings › Extensions fill in `spannercg.cloudProject` and `spannercg.cloudInstance`. Leave
   `spannercg.registryDatabase` empty unless your team uses another name.
2. Choose **Connect to Cloud Spanner**, which appears in the status once one of these is filled in. If you are not signed in to Google, oIDE asks, and Google's own sign-in opens in your browser.
   oIDE never sees your Google password or tokens.

**Connecting uploads nothing.** Projects that your team published can be used at once. For any other project,
**Publish to Cloud Spanner** in its status asks first and says what is uploaded (see [Privacy](/guide/privacy#spannercg)).

If you leave these settings empty, oIDE never mentions or checks Cloud Spanner: everything stays on this computer.

You can change between local and Cloud at any time; oIDE asks first and keeps the old database.

## What is installed, and where

| What | Where | Size |
| --- | --- | --- |
| The `spannercg` program, version 0.1.19, from the npm registry | `cli` in the extension's own folder: `extension-data/oide_ext-spannercg-…` in [oIDE's app data folder](/faq#where-is-my-data) | About 230 MB |
| Each project's index | `.spannercg` in the project's folder, hidden from git through `.git/info/exclude` | Grows with the project |
| Spanner Omni, only if you choose it | A Docker image, and a container, volume and network named `oide-spanner-omni` | About 463 MB to download, 1.2 GB on disk, plus the indexes. Up to 8 GB of memory and 4 processors while oIDE runs |
| The database connection, only with a database | `spannercg/config.json` in `%APPDATA%` (Windows) or `~/.config`. Your terminal's `spannercg` uses the same one | A few lines, no passwords |

oIDE changes no program that you installed yourself, and nothing in your project's own files.

## When something is wrong

The status in Settings › Extensions says what, with a button for the next step. The project's row in the
Projects sidebar shows an icon: a spinner while it works, amber when it needs you, red when it failed. Click it to go there.

| The status says | What to do |
| --- | --- |
| spannercg needs Node.js … | **Open nodejs.org**, install it, choose **Retry**. Restart oIDE if it is still not found. |
| No connection to the npm registry | Check your connection and npm's proxy settings, then **Retry** |
| Trust this project to index it | Trust the project in Settings › Projects |
| Indexing failed | Read SpannerCG's own words below it, then **Retry** |
| Out of date since … | Agents keep the older index. oIDE tries again by itself; **Retry** does it now |
| Up to date, with a note that the copy in the database is older | Nothing: agents in this project have the newest index. For questions from other projects, choose **Rebuild index…** or **Retry** there |
| Docker is not running | Start Docker, then **Retry** |
| Local Spanner Omni was stopped | **Start again**. Your indexes are kept. |

## Remove everything

Do this in order, while the extension is still on:

1. For each project: right-click it and choose **Remove spannercg index…**.
2. If you use local Spanner Omni: **Remove local Spanner Omni** in Settings › Extensions. It deletes the container, its data, the
   downloaded image and the connection.
3. In Marketplace, untick your projects under **Enabled for**. Agents you start after that no longer get SpannerCG.
4. The program itself stays, in case you turn the extension on again. To delete it too, quit oIDE and delete the folder
   `extension-data/oide_ext-spannercg-…` in [oIDE's app data folder](/faq#where-is-my-data).

What you published to Cloud Spanner stays there for your team: oIDE deletes nothing in it. Whoever runs the
instance can delete a project with `spannercg drop-repo`.

Prefer a terminal, or want to know more? See the
[extension's README](https://github.com/frostlogic-ab/oIDE/blob/main/extensions/spannercg/README.md).
