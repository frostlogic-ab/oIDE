# Privacy and telemetry

Your code, prompts, agent output and file paths stay on your computer. oIDE can send **anonymous
usage analytics** and **crash and error reports**, and only if you agree. If you turn on SpannerCG, you can also choose to
[publish a project's code index](#spannercg) to your team's Google Cloud.

## Your choice

- **Once, after setup**: when you leave [setup](/guide/getting-started#the-first-start-setup) for the first time, oIDE asks. "Share usage and crash reports" turns both on, "No thanks" keeps
  them off for good. Close the question without choosing and it may ask on one more launch, then never.
- **Settings › Privacy**: "Share anonymous usage analytics" and "Send crash and error reports". Off
  stops sending at once; both off also deletes the random install id. "See what's sent" lists every
  event oIDE can send.
- **Counting open copies**: with usage analytics off, oIDE still sends the name of the screen you
  open (such as `/wall`) with a random id that lasts until you quit, and nothing else, so we can see
  how many copies of oIDE are running.
- **Environment**: `DO_NOT_TRACK=1` or `OIDE_TELEMETRY=0` turns everything off, screen names too.

## What is sent

Screens you open (as names like `/wall`), features you use (for example an agent was started with
model family `opus` in a worktree, a permission was allowed for a `Bash` tool, a search ran, a
setting changed, never its value), counts and timings in ranges, performance numbers, versions of
oIDE, the CLI and Electron, your OS, language, OS region (country) and screen size range, and a
random install id.

Crash and error reports hold the kind of error, its message with paths, names, links, quoted text and
tokens removed, and locations in oIDE's own code only.

## What is never sent

Code, prompts, agent output, file names or paths, project, repository or branch names, agent titles
or goals, tool inputs, commit messages, artifacts, extension settings, environment values, links you
open, custom or local extension names, and anything about your Claude account. The app does no
session or screen recording.

## How it is sent

oIDE's main process sends to the maintainers' [Umami](https://umami.is) server through a network
session that can reach that one host. The app window loads no analytics script and has no network
access. The server sees your IP address, as with any request. Usage statistics send a fixed
placeholder address instead, so Umami stores no location for them, only the country from your
operating system's region settings; for crash and error reports Umami keeps the country, region and
city. Nothing is saved on your computer to send later.

Building oIDE yourself? `OIDE_UMAMI_HOST` and `OIDE_UMAMI_WEBSITE_ID` point it at your own Umami;
an empty value builds it without telemetry.

## SpannerCG

The [SpannerCG](/guide/spannercg) extension is off until you turn it on. Then:

| When | What leaves your computer |
| --- | --- |
| You accept the install | Your npm downloads the program from the npm registry (registry.npmjs.org, or the one your npm is set to). Nothing about your code is sent. |
| Your project is indexed | Nothing. The index is a folder in your project. |
| You accept Spanner Omni | Your Docker downloads it from Google (`us-docker.pkg.dev`). It runs on this computer, other computers cannot reach it, and your index stays in it. |
| You connect to Cloud Spanner | A sign-in to Google through your own `gcloud`, and requests to your team's instance. Nothing about your code: connecting only reads. |
| You choose **Publish to Cloud Spanner** for a project, and say yes | That project's code graph goes to your team's instance, where everyone who can read the instance sees it: file paths, sizes and checksums, the names and signatures of functions, classes and variables, doc comments, what calls or uses what with line numbers, and the id of the last commit. Changes you have not committed are included. The text of your files is not uploaded. Later changes follow by themselves until you choose **Remove spannercg index…**, or turn off the extension or `spannercg.autoSync`. |

As with any download, the registry and Google see your IP address. oIDE never publishes a project by itself to a database outside this
computer, and never reads your Google sign-in. If your own `spannercg` is connected to a database on `localhost`, oIDE takes it for one on this
computer, also when that is a tunnel to another one.

An agent that asks the index gets source code in the answer, and sends it to its model like any file it reads. If you use a
`spannercg` that you installed yourself, it may look for a newer version on GitHub when an agent starts it; oIDE's own copy does not.

oIDE's analytics, if you agreed to them, say only that a built-in extension was turned on or off, that an extension's item on a
project's menu was used, and how such work ended: no names of projects, databases or files.

## The getoide.com website

The website is separate from the app. It loads the maintainers' [Umami](https://umami.is) scripts
from `data.frostlogic.se`: page views (page address, referrer, browser, OS, screen size and the
country from your IP address) and session replay, which records how you move through and click on
the pages so we can see where the site is confusing. The home page also sends a named event when
you click a button or link on it (for example "download" with the system and file type you picked,
or "discord"); these carry only fixed labels, never the link address or text you typed. Umami uses no
cookies. Nothing from the website
is linked to the app's telemetry or its install id. Block `data.frostlogic.se` in your browser or
use a content blocker to opt out.

## Local crash reports

Local crash reports (Settings › Privacy › Save crash reports on this computer) are separate: they stay
on your computer.
