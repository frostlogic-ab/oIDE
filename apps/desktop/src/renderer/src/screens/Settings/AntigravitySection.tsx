import { AGY_DEFAULT_MODEL, TESTED_AGY_RANGE, type CliInfo, type CliModel, type Settings } from '@oide/protocol';
import { cn } from '@oide/ui';
import { useAgy } from '../../stores/agy';
import { formatResetIn, formatResetTime } from '../../lib/format';
import { useTerminals } from '../../stores/terminals';
import { CliPathInput, ExtraFlagsInput, MODE_OPTIONS } from './ClaudeCodeSection';
import { CliInstallHelp } from './CliInstallHelp';
import { H1, Rd, Row, Sec, describedBy, inp, savePatch } from './ui';

/** agy's own modes (recorded on agy 1.5.20): Manual, Edit automatically, Auto, Plan; Bypass is a launch flag. */
const AGY_MODES = MODE_OPTIONS.map((m) => (m.value === 'auto' ? { ...m, label: 'Auto: approves edits and safe commands, asks before irreversible ones' } : m));

export type AgyHealth = 'checking' | 'missing' | 'sign-in' | 'sign-in-checking' | 'sign-in-unknown' | 'untested' | 'connected';

export function agyHealth(info: CliInfo | null, detected: boolean, checking = false): AgyHealth {
  if (!info) return detected ? 'missing' : 'checking';
  if (!info.found) return 'missing';
  if (info.signedIn === 'no') return 'sign-in';
  if (!info.inTestedRange) return 'untested';
  if (info.signedIn !== 'yes') return checking ? 'sign-in-checking' : 'sign-in-unknown';
  return 'connected';
}

/** `agy models` grouped by family for a select: Gemini 4 Hydrogen (High, Medium…), Gemini 3.8 Flash… */
export function agyModelGroups(models: readonly CliModel[]): Array<{ family: string; models: CliModel[] }> {
  const out: Array<{ family: string; models: CliModel[] }> = [];
  for (const m of models) {
    const family = m.label.replace(/\s*\([^)]*\)\s*$/, '').trim() || m.id;
    let g = out.find((x) => x.family === family);
    if (!g) out.push((g = { family, models: [] }));
    g.models.push(m);
  }
  return out;
}

/**
 * Settings › Agent CLIs › Antigravity (ADR 0030): the user's own `agy`, its sign-in (a terminal running
 * agy, Google's own flow) and the defaults of new Antigravity agents.
 */
export function AntigravitySection({ settings }: { settings: Settings }) {
  const info = useAgy((s) => s.info);
  const detected = useAgy((s) => s.detected);
  const checking = useAgy((s) => s.checking);
  const health = agyHealth(info, detected, checking);
  const ag = settings.antigravity;

  const check = () => useAgy.getState().detect(true);
  const signIn = () => useTerminals.getState().openSignIn(undefined, 'Antigravity', 'antigravity');

  const tone = health === 'connected' || health === 'untested' ? 'ok' : health === 'missing' ? 'bad' : health === 'sign-in-checking' || health === 'sign-in-unknown' ? 'idle' : 'warn';
  const title =
    health === 'connected'
      ? 'Antigravity CLI found and signed in'
      : health === 'untested'
        ? 'Antigravity CLI found, version not tested with oIDE'
        : health === 'sign-in'
          ? 'Antigravity CLI found, not signed in'
          : health === 'missing'
            ? 'Antigravity CLI not found'
            : health === 'sign-in-checking'
              ? 'Antigravity CLI found, checking sign-in…'
              : health === 'sign-in-unknown'
                ? 'Antigravity CLI found, sign-in not checked'
                : 'Looking for the Antigravity CLI…';
  const models = info?.models ?? [];
  // agy says only when the quota is used up and when it resets, not how much is left.
  const quotaUntil = info?.rateLimitedUntil !== undefined && info.rateLimitedUntil > Date.now() ? info.rateLimitedUntil : undefined;
  const modes = AGY_MODES.filter((m) => m.value !== 'bypassPermissions' || ag.allowBypass || ag.defaultMode === 'bypassPermissions');
  // A saved model agy no longer lists stays selectable, so the select never shows another value.
  const savedMissing = ag.defaultModel && ag.defaultModel !== AGY_DEFAULT_MODEL && !models.some((m) => m.id === ag.defaultModel);

  return (
    <>
      <H1>Antigravity</H1>
      <Rd>
        oIDE runs your installed Antigravity CLI (<span className="font-mono">agy</span>) for every Antigravity agent, over the Agent Client Protocol. It uses your own Google sign-in and
        Antigravity plan. Antigravity is a Google product.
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
          {info?.found && <span className={cn('font-mono text-[12px]', tone === 'ok' ? 'text-[#A8C9BA]' : 'text-ink-3')}>{`${info.path ?? 'agy'} · ${info.version ?? 'unknown version'}`}</span>}
          {health === 'missing' && <CliInstallHelp provider="antigravity" cliPath={ag.cliPath} />}
          <span className={cn('text-[11.5px]', tone === 'ok' ? 'text-[#A8C9BA]' : 'text-ink-3')}>
            Tested with {TESTED_AGY_RANGE.min} – {TESTED_AGY_RANGE.max}
            {info?.found && info.signedIn !== 'yes' ? ' · Signed-in state is known once an agent starts' : ''}
            {info?.planName ? ` · Plan: ${info.planName}` : ''}
          </span>
          {quotaUntil !== undefined && (
            <span className="text-[11.5px] text-warn">
              Quota used up · resets {formatResetIn(quotaUntil)} ({formatResetTime(quotaUntil)}). Antigravity agents wait until then; oIDE does not retry.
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
      <Row title="CLI path" desc="Leave empty to find agy on your shell's PATH or where Google's installer puts it.">
        {({ titleId, descId }) => <CliPathInput section="antigravity" value={ag.cliPath ?? ''} labelledBy={titleId} describedById={descId} />}
      </Row>
      <Row title="Extra CLI flags" desc="Added to every agy acp session, for example --sandbox. Flags oIDE sets itself are ignored.">
        {({ titleId, descId }) => <ExtraFlagsInput section="antigravity" value={ag.extraFlags} labelledBy={titleId} describedById={descId} placeholder="--sandbox" />}
      </Row>

      <Sec>Defaults for new Antigravity agents</Sec>
      <Row title="Model" desc={models.length ? 'The model and thinking level new agents start with. Change it on a running agent from its model menu.' : 'agy lists its models once it is found and signed in.'}>
        {({ titleId, descId }) => (
          <select
            aria-labelledby={titleId}
            aria-describedby={descId}
            className={inp}
            value={ag.defaultModel ?? AGY_DEFAULT_MODEL}
            onChange={(e) => void savePatch({ antigravity: { defaultModel: e.target.value === AGY_DEFAULT_MODEL ? null : e.target.value } })}
          >
            <option value={AGY_DEFAULT_MODEL}>Antigravity’s default</option>
            {savedMissing && <option value={ag.defaultModel}>{ag.defaultModel} (not listed by agy)</option>}
            {agyModelGroups(models).map((g) => (
              <optgroup key={g.family} label={g.family}>
                {g.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </Row>
      <Row title="Default mode" desc="The permission mode new Antigravity agents start in. Change it on a running agent from the mode menu in its header, or with Shift + Tab.">
        {({ titleId, descId }) => (
          <select aria-labelledby={titleId} aria-describedby={descId} className={inp} value={ag.defaultMode} onChange={(e) => void savePatch({ antigravity: { defaultMode: e.target.value } })}>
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
            Shows Bypass for Antigravity agents. They then run with agy&apos;s <span className="font-mono">--dangerously-skip-permissions</span> and never ask, so oIDE keeps them in a
            worktree. Switching a running agent in or out of Bypass restarts its session.
            {ag.allowBypass && <span className="block mt-1 text-warn">Bypass agents can run any command without asking. Only use it for work you would let run unattended.</span>}
          </>
        }
      >
        {({ titleId, descId }) => (
          <label className="flex items-center gap-2 touch:min-h-11 cursor-pointer">
            <input
              type="checkbox"
              className="accent-accent"
              aria-describedby={describedBy(titleId, descId)}
              checked={ag.allowBypass}
              onChange={(e) => {
                const on = e.target.checked;
                const patch: Record<string, unknown> = { allowBypass: on };
                if (!on && ag.defaultMode === 'bypassPermissions') patch.defaultMode = 'auto';
                void savePatch({ antigravity: patch });
              }}
            />
            Allowed
          </label>
        )}
      </Row>

      <Sec>How Antigravity agents differ</Sec>
      <ul className="m-0 mt-1 pl-5 flex flex-col gap-1.5 text-[12.5px] text-ink-2 leading-normal">
        <li>One Antigravity sign-in: agy keeps it in your system keychain, and oIDE never reads it. Its agents count toward the same Max running as every other agent on this computer.</li>
        <li>They always work in a worktree. agy edits files with its own tools without asking oIDE first, so every change is reviewed before it is merged.</li>
        <li>They ask before shell commands and MCP tools through oIDE&apos;s usual permission prompts; your agy permission settings still apply.</li>
        <li>Focus presets, routed subagents, your custom models, Claude Code accounts and plan-usage meters are Claude Code features.</li>
      </ul>
    </>
  );
}
