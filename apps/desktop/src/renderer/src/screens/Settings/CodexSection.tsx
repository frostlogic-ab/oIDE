import { CODEX_DEFAULT_MODEL, TESTED_CODEX_RANGE, type CliInfo, type Settings } from '@oide/protocol';
import { cn } from '@oide/ui';
import { useCodex } from '../../stores/codex';
import { formatResetIn, formatResetTime } from '../../lib/format';
import { codexWindowLabel, liveCodexWindows } from '../../lib/planWindows';
import { useTerminals } from '../../stores/terminals';
import { CliPathInput, ExtraFlagsInput, MODE_OPTIONS } from './ClaudeCodeSection';
import { CliInstallHelp } from './CliInstallHelp';
import { H1, Rd, Row, Sec, describedBy, inp, savePatch } from './ui';

/**
 * Codex has no modes of its own over the app-server; oIDE sets its approval policy and sandbox per mode (ADR 0040,
 * recorded on codex 0.172.0). Auto is Codex's "on-request": it runs what its workspace sandbox allows and asks for more.
 */
const CODEX_MODES = MODE_OPTIONS.map((m) =>
  m.value === 'auto'
    ? { ...m, label: 'Auto: runs what its workspace sandbox allows, asks before anything more' }
    : m.value === 'plan'
      ? { ...m, label: 'Plan: read-only sandbox, file changes declined' }
      : m,
);

export type CodexHealth = 'checking' | 'missing' | 'sign-in' | 'sign-in-checking' | 'sign-in-unknown' | 'untested' | 'connected';

export function codexHealth(info: CliInfo | null, detected: boolean, checking = false): CodexHealth {
  if (!info) return detected ? 'missing' : 'checking';
  if (!info.found) return 'missing';
  if (info.signedIn === 'no') return 'sign-in';
  if (!info.inTestedRange) return 'untested';
  if (info.signedIn !== 'yes') return checking ? 'sign-in-checking' : 'sign-in-unknown';
  return 'connected';
}

export { codexWindowLabel };

/**
 * Settings › Agent CLIs › Codex (ADR 0040): the user's own `codex`, its sign-in (a terminal running `codex login`,
 * OpenAI's own flow) and the defaults of new Codex agents.
 */
export function CodexSection({ settings }: { settings: Settings }) {
  const info = useCodex((s) => s.info);
  const detected = useCodex((s) => s.detected);
  const checking = useCodex((s) => s.checking);
  const health = codexHealth(info, detected, checking);
  const cx = settings.codex;

  const check = () => useCodex.getState().detect(true);
  const signIn = () => useTerminals.getState().openSignIn(undefined, 'Codex', 'codex');

  const tone = health === 'connected' || health === 'untested' ? 'ok' : health === 'missing' ? 'bad' : health === 'sign-in-checking' || health === 'sign-in-unknown' ? 'idle' : 'warn';
  const title =
    health === 'connected'
      ? 'Codex CLI found and signed in'
      : health === 'untested'
        ? 'Codex CLI found, version not tested with oIDE'
        : health === 'sign-in'
          ? 'Codex CLI found, not signed in'
          : health === 'missing'
            ? 'Codex CLI not found'
            : health === 'sign-in-checking'
              ? 'Codex CLI found, checking sign-in…'
              : health === 'sign-in-unknown'
                ? 'Codex CLI found, sign-in not checked'
                : 'Looking for the Codex CLI…';
  const models = info?.models ?? [];
  const quotaUntil = info?.rateLimitedUntil !== undefined && info.rateLimitedUntil > Date.now() ? info.rateLimitedUntil : undefined;
  const modes = CODEX_MODES.filter((m) => m.value !== 'bypassPermissions' || cx.allowBypass || cx.defaultMode === 'bypassPermissions');
  const savedMissing = cx.defaultModel && cx.defaultModel !== CODEX_DEFAULT_MODEL && !models.some((m) => m.id === cx.defaultModel);

  return (
    <>
      <H1>Codex</H1>
      <Rd>
        oIDE runs your installed Codex CLI (<span className="font-mono">codex</span>) for every Codex agent, over Codex&apos;s own app-server protocol. It uses your own sign-in and
        plan. Codex is an OpenAI product.
      </Rd>

      <div
        role="status"
        className={cn(
          'flex items-center gap-3 mt-[18px] p-3.5 rounded-xl border flex-wrap',
          tone === 'ok' && 'border-ok-line bg-ok-bg-2',
          tone === 'warn' && 'border-warn-line bg-warn-bg',
          tone === 'bad' && 'border-bad-line bg-bad-bg',
          tone === 'idle' && 'border-line-2 bg-card',
        )}
      >
        <span aria-hidden="true" className={cn('w-[9px] h-[9px] rounded-full', tone === 'ok' ? 'bg-ok' : tone === 'warn' ? 'bg-warn' : tone === 'idle' ? 'bg-ink-4' : 'bg-bad')} />
        <div className="flex-1 min-w-[240px] flex flex-col gap-0.5">
          <span className={cn('font-semibold', tone === 'ok' ? 'text-[#C9E9DA]' : tone === 'warn' ? 'text-warn' : tone === 'idle' ? 'text-ink' : 'text-bad-bright')}>{title}</span>
          {info?.found && <span className={cn('font-mono text-[12px]', tone === 'ok' ? 'text-[#A8C9BA]' : 'text-ink-3')}>{`${info.path ?? 'codex'} · ${info.version ?? 'unknown version'}`}</span>}
          {health === 'missing' && <CliInstallHelp provider="codex" cliPath={cx.cliPath} />}
          <span className={cn('text-[11.5px]', tone === 'ok' ? 'text-[#A8C9BA]' : 'text-ink-3')}>
            Tested with {TESTED_CODEX_RANGE.min} – {TESTED_CODEX_RANGE.max}
            {info?.planName ? ` · Plan: ${info.planName}` : ''}
          </span>
          {liveCodexWindows(info?.usage, Date.now()).map((u) => (
            <span key={u.windowMinutes ?? 'usage'} className={cn('text-[11.5px]', tone === 'ok' ? 'text-[#A8C9BA]' : 'text-ink-3')}>
              {codexWindowLabel(u.windowMinutes)}: {Math.round(Math.min(100, u.usedPercent))}% used
              {u.resetsAt !== undefined ? ` · resets ${formatResetIn(u.resetsAt)}` : ''}
            </span>
          ))}
          {quotaUntil !== undefined && (
            <span className="text-[11.5px] text-warn">
              Usage limit reached · resets {formatResetIn(quotaUntil)} ({formatResetTime(quotaUntil)}). Codex agents wait until then; oIDE does not retry.
            </span>
          )}
        </div>
        {info?.found && (
          <button
            type="button"
            onClick={signIn}
            className={cn('h-[30px] touch:min-h-11 px-3 rounded-[7px] font-semibold text-[12.5px]', health === 'sign-in' ? 'border-0 bg-accent text-on-accent' : tone === 'idle' ? 'border border-line-3 bg-transparent text-ink-2' : 'border border-ok-line bg-transparent text-[#C9E9DA]')}
          >
            Sign in
          </button>
        )}
        <button
          type="button"
          onClick={() => void check()}
          disabled={checking}
          className={cn(
            'h-[30px] touch:min-h-11 px-3 rounded-[7px] border bg-transparent text-[12.5px] disabled:opacity-50',
            tone === 'ok' ? 'border-ok-line text-[#C9E9DA]' : tone === 'warn' ? 'border-warn-line text-warn' : tone === 'idle' ? 'border-line-3 text-ink-2' : 'border-bad-line text-bad-bright',
          )}
        >
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </div>

      <Sec>CLI</Sec>
      <Row title="CLI path" desc="Leave empty to find codex on your shell's PATH or where OpenAI's installer puts it.">
        {({ titleId, descId }) => <CliPathInput section="codex" value={cx.cliPath ?? ''} labelledBy={titleId} describedById={descId} />}
      </Row>
      <Row title="Extra CLI flags" desc="Added to every codex app-server: --enable, --disable, --strict-config, and -c for model tuning such as model_reasoning_effort. Other flags are ignored.">
        {({ titleId, descId }) => <ExtraFlagsInput section="codex" value={cx.extraFlags} labelledBy={titleId} describedById={descId} placeholder="-c model_reasoning_effort=high" />}
      </Row>

      <Sec>Defaults for new Codex agents</Sec>
      <Row title="Model" desc={models.length ? 'The model new agents start with. Change it on a running agent from its model menu.' : 'Codex lists its models once it is found.'}>
        {({ titleId, descId }) => (
          <select
            aria-labelledby={titleId}
            aria-describedby={descId}
            className={inp}
            value={cx.defaultModel ?? CODEX_DEFAULT_MODEL}
            onChange={(e) => void savePatch({ codex: { defaultModel: e.target.value === CODEX_DEFAULT_MODEL ? null : e.target.value } })}
          >
            <option value={CODEX_DEFAULT_MODEL}>Codex’s default</option>
            {savedMissing && <option value={cx.defaultModel}>{cx.defaultModel} (not listed by Codex)</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row title="Default mode" desc="The permission mode new Codex agents start in. Change it on a running agent from the mode menu in its header, or with Shift + Tab; it applies from the next turn.">
        {({ titleId, descId }) => (
          <select aria-labelledby={titleId} aria-describedby={descId} className={inp} value={cx.defaultMode} onChange={(e) => void savePatch({ codex: { defaultMode: e.target.value } })}>
            {modes.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row
        title="Allow Bypass permissions"
        desc={
          <>
            Shows Bypass for Codex agents. They then run with no approvals and no sandbox (Codex&apos;s <span className="font-mono">never</span> approval policy and full access), so oIDE
            keeps them in a worktree.
            {cx.allowBypass && <span className="block mt-1 text-warn">Bypass agents can run any command without asking. Only use it for work you would let run unattended.</span>}
          </>
        }
      >
        {({ titleId, descId }) => (
          <label className="flex items-center gap-2 touch:min-h-11 cursor-pointer">
            <input
              type="checkbox"
              className="accent-accent"
              aria-describedby={describedBy(titleId, descId)}
              checked={cx.allowBypass}
              onChange={(e) => {
                const on = e.target.checked;
                const patch: Record<string, unknown> = { allowBypass: on };
                if (!on && cx.defaultMode === 'bypassPermissions') patch.defaultMode = 'auto';
                void savePatch({ codex: patch });
              }}
            />
            Allowed
          </label>
        )}
      </Row>

      <Sec>How Codex agents differ</Sec>
      <ul className="m-0 mt-1 pl-5 flex flex-col gap-1.5 text-[12.5px] text-ink-2 leading-normal">
        <li>One Codex sign-in: Codex keeps it in its own folder, and oIDE never reads it. Its agents count toward the same Max running as every other agent on this computer.</li>
        <li>They always work in a worktree. In Auto and Bypass Codex changes files without asking oIDE first, so every change is reviewed before it is merged.</li>
        <li>They ask before commands, file changes and MCP tools through oIDE&apos;s usual permission prompts, and your permission rules apply to them.</li>
        <li>A Codex reviewer (Settings › Agents › Reviewer) runs in Codex&apos;s read-only sandbox, with its apps, plugins, hooks, web search and your own Codex MCP servers switched off; oIDE declines its file changes and every command Codex does not know to be read-only.</li>
        <li>Focus presets, routed subagents, your custom models and Claude Code accounts are Claude Code features.</li>
      </ul>
    </>
  );
}
