import { useEffect, useState } from 'react';
import { ORCHESTRATOR_REALTIME_LABELS, OrchestratorSettings, realtimeVoiceNotice, type OrchestratorRealtimeProvider } from '@oide/protocol';
import { cn } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { overPlainHttp } from '../../lib/web/plainHttp';
import { useOrchestrator } from '../../stores/orchestrator';
import { toast } from '../../stores/ui';
import { saveOrchestrator, type OrchestratorPrefs } from './orchestratorPatch';
import { Row, describedBy, fullOnPhone, inp, inpInvalid, outlineBtn, primaryBtn } from './ui';

/** A cloud provider's model or voice name, as `OrchestratorSettings` accepts it (an identifier). */
const realtimeNameOk = (v: string) => OrchestratorSettings.shape.realtimeModel.safeParse(v).success;

/**
 * A cloud voice mode: the notice, the person's own key (masked once stored, with Remove), the model and the voice.
 * The key goes only to `orchestrator.setRealtimeKey` and leaves the field once it is stored; it never comes back.
 * `onKeySaved` / `onKeyRemoved`: what the mode does then (`useVoiceMode`). `setup`: as setup's Voice step has it, where
 * saving the key also switches the orchestrator on (`off`: why it cannot) and the model and voice are left to Settings.
 */
export function CloudVoice({ provider, web, stored, o, setup, onKeySaved, onKeyRemoved }: { provider: OrchestratorRealtimeProvider; web: boolean; stored: boolean; o: Pick<OrchestratorPrefs, 'realtimeModel' | 'realtimeVoice'>; setup?: { off: string | undefined }; onKeySaved(): void; onKeyRemoved(): void }) {
  const name = ORCHESTRATOR_REALTIME_LABELS[provider];
  const vendor = provider === 'openai-realtime' ? 'OpenAI' : 'Google';
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setKey(''), [provider]);

  const setRealtimeKey = async (value: string | null) => {
    setBusy(true);
    try {
      useOrchestrator.getState().setStatus(await oide.invoke('orchestrator.setRealtimeKey', { provider, key: value }));
      return true;
    } catch (err) {
      toast(`Could not ${value === null ? 'remove' : 'save'} the key: ${ipcErrorMessage(err)}`, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const tooShort = key.trim().length > 0 && key.trim().length < 8;
  const keyDesc = web
    ? `${stored ? 'Stored' : `Paste your own ${vendor} API key. It is stored`} in an encrypted file in the server's profile, not in your browser, and sent only to ${vendor}. Everyone who can sign in to this oIDE server uses it.${stored ? ' oIDE never shows it again.' : ''}`
    : stored
      ? 'Stored in your system keychain. oIDE never shows it again.'
      : `Paste your own ${vendor} API key. It is stored in your system keychain and sent only to ${vendor}.`;

  return (
    <div className={cn('flex flex-col', !setup && 'mt-2')}>
      <div role="note" className={cn('p-3 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45] text-ink-2', !setup && 'mt-1')}>
        {realtimeVoiceNotice(provider)} The connection is open only while you talk. {name} only talks: every action still runs through your agent CLI, and approvals
        stay in oIDE. If the key is missing or refused, oIDE uses local voice.
      </div>
      {web && !stored && overPlainHttp() && (
        <p role="note" className="m-0 mt-2 p-3 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45] text-ink-2">
          This page is not encrypted (plain HTTP), so others on the network can read the key when you save it. Open oIDE over HTTPS or on localhost first.
        </p>
      )}
      <Row
        title={`${name} API key`}
        desc={keyDesc}
        error={tooShort ? 'That key looks too short.' : undefined}
        className={setup ? 'border-b-0! pb-0!' : ''}
      >
        {({ titleId, descId, errorId }) =>
          stored ? (
            <span className="flex items-center gap-2">
              <span aria-label="Key stored" className="font-mono text-[12px] text-ink-2 tracking-[0.15em]">
                ••••••••••••
              </span>
              <button type="button" className={outlineBtn} disabled={busy} aria-label={`Remove the ${name} API key`} onClick={() => void setRealtimeKey(null).then((ok) => ok && onKeyRemoved())}>
                Remove
              </button>
            </span>
          ) : (
            <form
              className={cn('flex items-center gap-2 phone:flex-wrap', fullOnPhone)}
              onSubmit={(e) => {
                e.preventDefault();
                const value = key.trim();
                if (value.length < 8 || setup?.off) return;
                void setRealtimeKey(value).then((ok) => {
                  if (!ok) return;
                  setKey('');
                  onKeySaved();
                });
              }}
            >
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-labelledby={titleId}
                aria-describedby={describedBy(descId, errorId)}
                aria-invalid={tooShort || undefined}
                className={cn(inp, 'w-[240px] font-mono', fullOnPhone, tooShort && inpInvalid)}
                placeholder="API key"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
              <button type="submit" className={setup ? primaryBtn : outlineBtn} disabled={busy || !!setup?.off || key.trim().length < 8} title={setup?.off}>
                {setup ? 'Save key and switch on' : 'Save key'}
              </button>
            </form>
          )
        }
      </Row>
      {!setup && (
        <>
          <RealtimeNameRow title="Model" field="realtimeModel" value={o.realtimeModel} desc={`The ${name} model. Empty uses ${vendor}’s default.`} />
          <RealtimeNameRow title="Voice" field="realtimeVoice" value={o.realtimeVoice} desc={`The ${name} voice that speaks replies. Empty uses ${vendor}’s default.`} />
        </>
      )}
    </div>
  );
}

function RealtimeNameRow({ title, field, value, desc }: { title: string; field: 'realtimeModel' | 'realtimeVoice'; value: string | undefined; desc: string }) {
  const [draft, setDraft] = useState(value ?? '');
  useEffect(() => setDraft(value ?? ''), [value]);
  const v = draft.trim();
  const bad = v !== '' && !realtimeNameOk(v);
  const commit = () => {
    if (bad || v === (value ?? '')) return;
    void saveOrchestrator({ [field]: v === '' ? null : v });
  };
  return (
    <Row title={title} desc={desc} error={bad ? 'Letters, digits, dots, colons, dashes and underscores only.' : undefined}>
      {({ titleId, descId, errorId }) => (
        <input
          aria-labelledby={titleId}
          aria-describedby={describedBy(descId, errorId)}
          aria-invalid={bad || undefined}
          className={cn(inp, 'w-[240px] font-mono', fullOnPhone, bad && inpInvalid)}
          placeholder="Provider default"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
        />
      )}
    </Row>
  );
}
