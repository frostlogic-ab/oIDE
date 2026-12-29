import { useEffect, useState } from 'react';
import type { FocusPreset, PermissionMode, Settings } from '@oide/protocol';
import { Tabs, cn, tabPanelProps } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { toast } from '../../stores/ui';
import { AccountsList } from './AccountsList';
import { CliStatusCard } from './CliStatusCard';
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
  const allowBypass = settings.claude.allowBypass;
  const modes = MODE_OPTIONS.filter((m) => m.value !== 'bypassPermissions' || allowBypass || settings.claude.defaultMode === 'bypassPermissions');

  return (
    <>
      <CliStatusCard provider="claude" settings={settings} className="mt-[18px]" />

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
