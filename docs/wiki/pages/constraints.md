# Constraints

Hard requirements from Anthropic's terms for running Claude Code on a Pro or Max plan inside another
product. Breaking any of them puts users' accounts at risk. Mirrored in [CLAUDE.md](../../../CLAUDE.md).

| Rule | In code |
| --- | --- |
| Drive the user's own, unmodified `claude` CLI | Find the binary on PATH or a user-set path and spawn it. Never bundle or patch it. |
| Sign-in only through Anthropic's flow | No login screen. Signed out → open a terminal running `claude`. |
| Never read, store or forward Claude credentials | No code touches `~/.claude/.credentials.json` or Claude keychain items. Env from an allow-list. `test/no-credentials.test.ts` enforces it. |
| No direct calls to Anthropic's API | Every model call goes through the CLI process. |
| No "Claude" in the product name or logo | The product is oIDE. |
| Respect plan limits | Queue beyond Max running (default 3, one limit for the whole computer across every account and CLI: ADR 0024 amendment 2026-12-10); no tight retry loops on rate limits. [Autopilot](autopilot.md) ([ADR 0039](../../adr/0039-autopilot-dispatch.md)) starts only with a free slot and nobody queued, not while the account is rate-limited (nor 2 minutes after the reset: a new start then is new queued work, not a retry), not at or above the usage ceiling, at most one start a minute per account and a daily cap per board, and not while too many of its agents wait for the person; event-driven with a 60 s floor. Each unattended card also has a [budget](autopilot.md#budget-per-card) (tokens, its reviewers' included, and working time): past it, the current turn finishes (no request is ever cut), then the agent is paused and handed to the person; nothing automated continues it. |

**Other agent CLIs** ([ADR 0030](../../adr/0030-agent-cli-providers-and-antigravity-over-acp.md), [antigravity](antigravity.md)): the same rules apply
to Google's Antigravity CLI. oIDE drives the user's own unmodified `agy`; sign-in happens only in agy itself (a
terminal running `agy`, Google's own flow), never through ACP `authenticate` from oIDE; no code reads the
keyring item or `~/.gemini` credentials (`test/no-credentials.test.ts` checks the Gemini/Antigravity paths too);
no HTTP calls to Google's model APIs; its agents count toward the same Max running as every other agent. The same holds for
OpenAI's Codex CLI ([ADR 0040](../../adr/0040-codex-over-its-app-server-protocol.md), [codex](codex.md)): the user's own
unmodified `codex`, driven over its own app-server protocol (no adapter); sign-in only in `codex login`; no code
reads `auth.json` in the Codex home or the "Codex Auth" keyring item (the credentials test checks both); no calls
to OpenAI's API; its agents count toward the same Max running as every other agent.

**Exception** ([ADR 0056](../../adr/0056-an-orchestrator-agent-the-person-talks-to.md), [orchestrator](orchestrator.md)): the
orchestrator's optional cloud realtime voice model, on the person's own API key, voice only; it never acts in oIDE
except through `orchestrator_send`.

Non-goals for v1: a full manual-editing IDE, cloud or multi-user features, a hosted
marketplace backend. Other agent CLIs were a non-goal until ADR 0030 (Antigravity first, then Codex over its own
protocol in ADR 0040; Cursor later).
