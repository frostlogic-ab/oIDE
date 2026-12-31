# FAQ

## Is oIDE made by Anthropic?

No. oIDE is an independent open-source project (MIT). It is **not affiliated with, endorsed by or
supported by Anthropic**. "Claude" and "Claude Code" are trademarks of Anthropic. That is also why the
product is called oIDE and its logo has no "Claude" in it.

## Does oIDE include Claude Code?

No. You install the Claude Code CLI yourself and sign in to it yourself; the **Agents** step of
[setup](/guide/getting-started#the-first-start-setup) shows whether oIDE found it and opens the sign-in. oIDE finds your `claude`
binary (the path you set in Settings > Claude Code, else your shell's `PATH`, else the folder its
installer uses, such as `~/.local/bin`) and starts it, unmodified, for each agent.

## oIDE says `claude`, `gh` or `node` is missing, but my terminal finds them

On macOS, an app opened from the Dock or Finder does not get the `PATH` your shell sets up in
`~/.zprofile` or `~/.zshrc`. oIDE asks your login shell for its `PATH` when it starts, so it, and
its agents, find the same programs as your terminal. Settings > Diagnostics shows how that went in
the **Shell PATH** row. If your shell takes more than 5 seconds to start, oIDE keeps the `PATH`
from an earlier start, or the one it was given. Make your startup files faster (they can check
`OIDE_RESOLVING_ENVIRONMENT=1` to skip slow work), or set **CLI path** in Settings > Claude Code.

## How does oIDE use my Pro or Max plan?

What oIDE does, and does not do, with your subscription:

- It drives **your own, unmodified** `claude` CLI. It never bundles, patches or re-implements Claude
  Code; it talks to the CLI through its own streaming JSON mode.
- Sign-in happens **only** through Anthropic's own flow, in a terminal running `claude`.
- It **never reads, stores, logs or forwards** your Claude credentials (no code touches the CLI's
  credential file or keychain item; a test enforces it).
- It makes **no direct calls** to Anthropic's API on your plan. Every model call goes through the CLI.
- It **respects plan limits**: at most 3 agents run at once by default, the rest queue, and rate-limit
  errors are shown with their reset time and never retried in a loop.

## Does oIDE send my code or prompts anywhere?

No. Prompts, code and paths stay on your computer, between you and the CLI you run. oIDE can send
anonymous usage analytics and crash reports, but only if you agree: it asks once, when you leave setup, both are off
until you say yes, and Settings › Privacy turns them off again at any time. They never contain your
code, prompts, file names or paths, project or branch names, or anything about your Claude account. See
[Privacy and telemetry](guide/privacy.md). Local crash reports (also opt-in) stay on your computer. Extensions you install and MCP servers you add can reach the network: check their
declared capabilities. The built-in [SpannerCG](/guide/spannercg) extension uploads an index of a project's code only when you choose to publish
that project to your team's Google Cloud.

## Why does each agent get its own worktree?

So agents can work in parallel without overwriting each other or your own uncommitted work. Each one
works on its own `oide/<slug>` branch; you review and merge when it is done. See
[Worktrees and review](/guide/worktrees-and-review).

## Can I use other models or providers?

Settings > Models > Your models adds third-party endpoints (a compatible API, a local server,
Bedrock, Vertex) for the lead agent. They are passed to the CLI as environment variables; keys are
kept in your OS keychain, or in [the vault](/guide/screens/vault#move-your-model-keys-here) if you move them there. Subagents use the Claude model families only.

oIDE also runs agents on two other CLIs you install yourself: Google's Antigravity CLI (`agy`) and OpenAI's Codex
CLI (`codex`). Each uses your own sign-in and plan, and oIDE drives the CLI itself, never the vendor's API. Codex
agents ask before commands, file changes and MCP tools through oIDE's prompts, and your permission rules apply to
them. Any of the three can review another's work (Settings > Agents > Reviewer). Set them up in
setup's **Agents** step, or later in Settings > Codex and Settings > Antigravity.

## Can I go through setup again?

Yes. **Settings > Setup** has every step at any time, also if you used oIDE before setup existed. So has **Set up oIDE** in the command bar (Ctrl/Cmd+K).
See [Getting started](/guide/getting-started#skip-it-and-come-back).

## How many agents can I run?

As many as you like in the queue; **Max running** (Settings > Agents, default 3) caps how many run at
once on this computer, across every account and CLI: with two Claude Code accounts and Max running 3, at most 3
run, whichever accounts they use. Codex and Antigravity agents count toward the same limit. Subagents add to your usage; Focus > Subagents shows their share of tokens.

## Can my team share one oIDE?

Yes. Run oIDE on a server with Docker Compose, behind a user name and password, and use it from a web
browser. Everyone who signs in shares the same Wall, boards and artifacts. Each teammate adds their
own Claude Code account in Settings > Claude Code > Accounts and picks the account for each agent in
Spawn. See [Run oIDE on a server](/guide/run-on-a-server).

## Why is the installer unsigned? Is it safe?

The project does not have code-signing accounts yet. Download only from the project's
[GitHub Releases](https://github.com/frostlogic-ab/oIDE/releases), which CI builds from the release commit
on `main`. See [Getting started](/guide/getting-started#unsigned-builds) for the OS warnings and how to
open the app, and [Settings > Updates](/guide/screens/settings#updates) for how unsigned builds update.

## Does oIDE update itself?

Yes, by default. Packaged builds look for updates on GitHub Releases (Stable or Beta channel), download
a new version in the background and install it when you quit oIDE. To restart into it at once, click
**Restart to update** and confirm. You can turn off **Download automatically** and **Install when oIDE
closes** in [Settings > Updates](/guide/screens/settings#updates).

Nothing downloads or installs by itself on two kinds of build: unsigned macOS builds cannot install
updates themselves and link to the release page instead, and Linux .deb and .rpm installs update
through your package manager.

## Where is my data?

| What | Where |
| --- | --- |
| Projects, agents, events, settings | `oide.db` in oIDE's app data folder: `%APPDATA%\oIDE` (Windows), `~/Library/Application Support/oIDE` (macOS), `~/.config/oIDE` (Linux) |
| Agent worktrees | `<app-data>/worktrees/` by default |
| Team settings | Each project's `.oide/` folder |
| Secrets for third-party services | Your OS keychain, or [the vault](/guide/screens/vault#move-your-mcp-tokens-here) for what you put or moved there |
| What extensions keep, such as the program that [SpannerCG](/guide/spannercg) installs | `<app-data>/extension-data/` |

Events older than 30 days are compacted to summaries.

## Can a repository I clone run commands through oIDE?

Not until you trust it. Untrusted projects cannot run their setup command, pre-approve tools, start
project MCP servers or turn on extensions. See [Security model](/guide/security-model#workspace-trust).

## Can I sync artifacts with claude.ai?

Not today: there is no public API for claude.ai artifacts, and oIDE never uses your claude.ai
sign-in, so it can't download them itself, not even public ones. You can bring in a copy: in **New
artifact**, paste the link under **A link** and an agent opens it with your own Claude Code CLI and
copies its files (you can follow it on the Wall), or choose or drop the files you downloaded under
**Files**. A link can fail with a reason, for example when the CLI has no tool that can read that
kind of link. **Update** retrieves the link again later; nothing syncs on its own. See
[Artifacts](/guide/screens/artifacts#a-link-an-agent-retrieves-it).

## How do I report a security problem?

Privately, through GitHub's "Report a vulnerability" on the repository. See the
[security policy](https://github.com/frostlogic-ab/oIDE/blob/main/SECURITY.md).
