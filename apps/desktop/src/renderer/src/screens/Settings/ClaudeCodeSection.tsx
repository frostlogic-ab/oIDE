import { useEffect, useState } from 'react';
import { TESTED_CLI_RANGE, type FocusPreset, type PermissionMode, type Settings } from '@oide/protocol';
import { Tabs, cn, tabPanelProps } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { cliHealth, useCli } from '../../stores/cli';
import { useTerminals } from '../../stores/terminals';
import { toast } from '../../stores/ui';
import { AccountsList } from './AccountsList';
import { CliInstallHelp } from './CliInstallHelp';
import { ModelsSection } from './ModelsSection';
import { H1, Rd, Row, Sec, describedBy, fullOnPhone, inp, inpSm, outlineBtn, savePatch } from './ui';

export const MODE_OPTIONS: Array<{ value: PermissionMode; label: string }> = [
  { value: 'auto', label: 'Auto: approves safe actions, pauses on risky ones' },
  { value: 'default', label: 'Manual: asks before every edit' },
  { value: 'acceptEdits', label: 'Edit automatically' },
  { value: 'plan', label: 'Plan' },
  { value: 'bypassPermissions', label: 'Bypass permissions' },
];

export type ClaudeTab = 'cli' | 'models';

/**
 * Settings › Agent CLIs › Claude Code: two tabs, "CLI & accounts" (route section `cli`) and "Models"
 * (route section `models`, the focus presets and your models, which only Claude Code agents use).
 */
export function ClaudeCodeSection({ settings, tab, onTab, builtIns }: { settings: Settings; tab: ClaudeTab; onTab: (t: ClaudeTab) => void; builtIns: FocusPreset[] | null }) {
  return (
    <>
      <H1>Claude Code</H1>
      <Rd>oIDE runs your installed Claude Code CLI for every Claude Code agent. It uses your own sign-in and plan.</Rd>
      <Tabs
        label="Claude Code settings"
        idPrefix="claude-settings"
        className="mt-4 border-b border-line"
        tabs={[
          { id: 'cli', label: 'CLI & accounts' },
          { id: 'models', label: 'Models' },
        ]}
        value={tab}
        onChange={onTab}
      />
      <div {...tabPanelProps('claude-settings', tab)} className="outline-none flex flex-col">
        {tab === 'models' ? <ModelsSection settings={settings} builtIns={builtIns} embedded /> : <ClaudeCliTab settings={settings} goModels={() => onTab('models')} />}
      </div>
    </>
  );
}

function ClaudeCliTab({ settings, goModels }: { settings: Settings; goModels: () => void }) {
  const info = useCli((s) => s.info);
  const detected = useCli((s) => s.detected);
  const checking = useCli((s) => s.checking);
  const health = cliHealth(info, detected, checking);

  const signIn = () => {
    useTerminals.getState().openSignIn();
  };
  const check = () => useCli.getState().detect(true);

  const tone = health === 'connected' || health === 'untested' ? 'ok' : health === 'missing' ? 'bad' : health === 'sign-in-checking' || health === 'sign-in-unknown' ? 'idle' : 'warn';
  const title =
    health === 'connected'
      ? 'CLI found and signed in'
      : health === 'untested'
        ? 'CLI found, version not tested with oIDE'
        : health === 'sign-in'
          ? 'CLI found, not signed in'
          : health === 'missing'
            ? 'Claude Code CLI not found'
            : health === 'checking'
              ? 'Looking for the CLI…'
              : health === 'sign-in-checking'
                ? 'CLI found, checking sign-in…'
                : health === 'sign-in-unknown'
                  ? 'CLI found, sign-in not checked'
                  : 'CLI status unknown';

  const allowBypass = settings.claude.allowBypass;
  const modes = MODE_OPTIONS.filter((m) => m.value !== 'bypassPermissions' || allowBypass || settings.claude.defaultMode === 'bypassPermissions');

  return (
    <>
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
          {info?.found && <span className={cn('font-mono text-[12px]', tone === 'ok' ? 'text-[#A8C9BA]' : 'text-ink-3')}>{`${info.path ?? 'claude'} · ${info.version ?? 'unknown version'}`}</span>}
          {health === 'missing' && <CliInstallHelp provider="claude" cliPath={settings.claude.cliPath} />}
          <span className={cn('text-[11.5px]', tone === 'ok' ? 'text-[#A8C9BA]' : 'text-ink-3')}>
            Tested with {TESTED_CLI_RANGE.min} – {TESTED_CLI_RANGE.max}
            {/* Learned from the first agent's init or an auth error; until then the card does not claim it. */}
            {tone === 'idle' ? ' · Signed-in state is known once an agent starts' : ''}
          </span>
        </div>
        {health === 'sign-in' && (
          <button type="button" onClick={signIn} className="h-[30px] touch:min-h-11 px-3 rounded-[7px] border-0 bg-accent text-on-accent font-semibold text-[12.5px]">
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

      <AccountsList settings={settings} />

      <Sec>CLI</Sec>
      <Row title="CLI path" desc="Leave empty to find claude on your shell's PATH or where its installer puts it.">
        {({ titleId, descId }) => <CliPathInput section="claude" value={settings.claude.cliPath ?? ''} labelledBy={titleId} describedById={descId} />}
      </Row>

      <Sec>Defaults for new agents</Sec>
      <Row title="Models" desc="Focus presets and the default focus live in the Models tab.">
        {() => (
          <button type="button" onClick={goModels} className={cn(outlineBtn, 'h-8 rounded-md')}>
            Open Models
          </button>
        )}
      </Row>
      <Row title="Default mode" desc="The permission mode new agents start in. Change it on a running agent from the mode menu in its header, or with Shift + Tab.">
        {({ titleId, descId }) => (
          <select
            aria-labelledby={titleId}
            aria-describedby={descId}
            className={inp}
            value={settings.claude.defaultMode}
            onChange={(e) => void savePatch({ claude: { defaultMode: e.target.value } })}
          >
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
            Shows Bypass in the mode list. Agents in this mode never ask before running commands, in their own worktree or, if you pick it, in the project folder itself.
            {allowBypass && (
              <span className="block mt-1 text-warn">Bypass agents can run any command without asking. Only use it for work you would let run unattended.</span>
            )}
          </>
        }
      >
        {({ titleId, descId }) => (
          <label className="flex items-center gap-2 touch:min-h-11 cursor-pointer">
            <input
              type="checkbox"
              className="accent-accent"
              aria-describedby={describedBy(titleId, descId)}
              checked={allowBypass}
              onChange={(e) => {
                const on = e.target.checked;
                const patch: Record<string, unknown> = { allowBypass: on };
                if (!on && settings.claude.defaultMode === 'bypassPermissions') patch.defaultMode = 'auto';
                void savePatch({ claude: patch });
              }}
            />
            Allowed
          </label>
        )}
      </Row>
      <Row title="Extra CLI flags" desc="Added to every session.">
        {({ titleId, descId }) => <ExtraFlagsInput section="claude" value={settings.claude.extraFlags} labelledBy={titleId} describedById={descId} />}
      </Row>
    </>
  );
}

/** The CLI path of an agent CLI (`claude.cliPath`, `antigravity.cliPath` or `codex.cliPath`). */
export function CliPathInput({ section, value, labelledBy, describedById }: { section: 'claude' | 'antigravity' | 'codex'; value: string; labelledBy: string; describedById?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const v = draft.trim();
    if (v === value) return;
    void savePatch({ [section]: { cliPath: v ? v : null } });
  };
  // SEC-29: a typed path asks for a native confirmation in main; one chosen here does not.
  const browse = async () => {
    try {
      const p = await oide.invoke('dialog.pickCli', section === 'claude' ? undefined : { provider: section });
      if (p) void savePatch({ [section]: { cliPath: p } });
    } catch (err) {
      toast(`Could not open the file picker: ${ipcErrorMessage(err)}`, 'error');
    }
  };
  return (
    <span className={cn('inline-flex items-center gap-2', fullOnPhone)}>
      <input
        type="text"
        aria-labelledby={labelledBy}
        aria-describedby={describedById}
        className={cn(inpSm, 'w-[200px] phone:flex-1')}
        placeholder="auto-detect"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      <button type="button" className={outlineBtn} onClick={() => void browse()}>
        Browse…
      </button>
    </span>
  );
}

/** Extra flags of an agent CLI (`claude.extraFlags` or `antigravity.extraFlags`). */
export function ExtraFlagsInput({ section, value, labelledBy, describedById, placeholder = '--verbose' }: { section: 'claude' | 'antigravity' | 'codex'; value: string; labelledBy: string; describedById?: string; placeholder?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft.trim() === value) return;
    void savePatch({ [section]: { extraFlags: draft.trim() } });
  };
  return (
    <input
      type="text"
      aria-labelledby={labelledBy}
      aria-describedby={describedById}
      className={cn(inpSm, 'w-[282px]', fullOnPhone)}
      placeholder={placeholder}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  );
}
