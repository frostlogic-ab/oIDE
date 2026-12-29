/**
 * Where voice runs (`orchestrator.voiceMode`): the radios, and the rule that a cloud mode is saved only once its key is
 * stored. Settings › Orchestrator draws them; setup's Voice step can too. The key itself is CloudVoice.tsx.
 */
import { useId, useState } from 'react';
import { ORCHESTRATOR_REALTIME_LABELS, type OrchestratorRealtimeProvider, type OrchestratorVoiceMode } from '@oide/protocol';
import { cn } from '@oide/ui';
import { useOrchestrator } from '../../stores/orchestrator';
import { saveOrchestrator } from './orchestratorPatch';
import { Rd } from './ui';

const VOICE_MODES: ReadonlyArray<{ value: OrchestratorVoiceMode; label: string; desc: string }> = [
  { value: 'local', label: 'On this computer', desc: 'Speech-to-text and the Kokoro voice run on this computer. No audio leaves it.' },
  { value: 'openai-realtime', label: ORCHESTRATOR_REALTIME_LABELS['openai-realtime'], desc: 'The fastest conversation, on your own OpenAI API key.' },
  { value: 'gemini-live', label: ORCHESTRATOR_REALTIME_LABELS['gemini-live'], desc: 'The fastest conversation, on your own Gemini API key.' },
];

/** The local mode in web mode: the server's own models. */
const SERVER_VOICE = { label: 'On the server', desc: 'Speech-to-text and the Kokoro voice run on your oIDE server. Audio goes only between it and your browser.' };

export const isCloudMode = (m: OrchestratorVoiceMode): m is OrchestratorRealtimeProvider => m !== 'local';

/**
 * The voice mode to show and what picking one does. `saved`: `orchestrator.voiceMode`. A cloud mode picked without a
 * stored key is `shown` (with its key field) but not saved until `keySaved`; pass `keySaved` and `keyRemoved` to CloudVoice.
 */
export function useVoiceMode(saved: OrchestratorVoiceMode) {
  const keys = useOrchestrator((s) => s.status?.realtimeKeys);
  const [pending, setPending] = useState<OrchestratorRealtimeProvider | null>(null);
  const shown: OrchestratorVoiceMode = pending ?? saved;
  const hasKey = (mode: OrchestratorVoiceMode) => isCloudMode(mode) && !!keys?.[mode];
  return {
    shown,
    /** Whether the key of the shown cloud mode is stored. */
    stored: hasKey(shown),
    pick: (mode: OrchestratorVoiceMode) => {
      if (isCloudMode(mode) && !hasKey(mode)) {
        setPending(mode);
        return;
      }
      setPending(null);
      if (mode !== saved) void saveOrchestrator({ voiceMode: mode });
    },
    /** `save`: how the mode is saved, for a caller that switches the orchestrator on with it. */
    keySaved: (save: (voiceMode: OrchestratorVoiceMode) => Promise<unknown> = (voiceMode) => saveOrchestrator({ voiceMode })) => {
      // Shown until it is saved; another mode picked meanwhile stays picked.
      void save(shown).finally(() => setPending((now) => (now === shown ? null : now)));
    },
    keyRemoved: () => {
      setPending(null);
      if (saved === shown) void saveOrchestrator({ voiceMode: 'local' });
    },
  };
}

export function VoiceModeRadios({ value, web, onChange }: { value: OrchestratorVoiceMode; web: boolean; onChange(mode: OrchestratorVoiceMode): void }) {
  const base = useId();
  return (
    <div role="radiogroup" aria-label="Voice mode" className="flex flex-col gap-1 mt-2">
      {VOICE_MODES.map((m) => {
        const id = `${base}-${m.value}`;
        const { label, desc } = web && m.value === 'local' ? SERVER_VOICE : m;
        return (
          <label key={m.value} htmlFor={id} className={cn('flex items-start gap-2.5 px-3 py-2.5 rounded-lg border cursor-pointer', value === m.value ? 'border-line-3 bg-selected' : 'border-line-2 bg-transparent hover:bg-raised')}>
            <input id={id} type="radio" name={base} className="accent-accent mt-[3px]" checked={value === m.value} onChange={() => onChange(m.value)} aria-describedby={`${id}-d`} />
            <span className="flex flex-col gap-0.5">
              <span className="font-semibold text-[13px]">
                {label}
                {m.value === 'local' && <span className="ml-1.5 font-normal text-ink-3 text-[12px]">default</span>}
              </span>
              <Rd id={`${id}-d`}>{desc}</Rd>
            </span>
          </label>
        );
      })}
    </div>
  );
}
