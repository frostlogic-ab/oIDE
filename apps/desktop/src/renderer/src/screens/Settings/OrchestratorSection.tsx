import { useEffect, useState } from 'react';
import {
  AGY_DEFAULT_MODEL,
  CODEX_DEFAULT_MODEL,
  DEFAULT_VIDEO_VOICE,
  KOKORO_MODEL,
  ORCHESTRATOR_CONFIRM_SECONDS,
  ORCHESTRATOR_REALTIME_LABELS,
  ORCHESTRATOR_STT_MODELS,
  OrchestratorSettings,
  STT_LANGUAGES,
  STT_MODELS,
  VOICE_DICTATION_QUIET_MS,
  VOICE_MESSAGE_MAX_MS,
  VOICE_PRESS_LINES,
  formatModelSize,
  realtimeVoiceNotice,
  type AgentProvider,
  type CliModel,
  type Effort,
  type OrchestratorAnnounceScope,
  type OrchestratorDriveSpeed,
  type OrchestratorPresentation,
  type OrchestratorRealtimeProvider,
  type OrchestratorSttModel,
  type OrchestratorTapSend,
  type OrchestratorVoiceMode,
  type Settings,
  type VoiceModelStatus,
  type VoiceOutModelStatus,
} from '@oide/protocol';
import { Kbd, Toggle, cn } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { comboLabel, keymap } from '../../lib/keymap';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useOrchestrator } from '../../stores/orchestrator';
import { settingsAnchorId } from '../../stores/router';
import { toast } from '../../stores/ui';
import { chooseMicrophone, microphoneName, realMicrophones, type ListedMicrophone } from '../../lib/voice/chooseMicrophone';
import { listMicrophones, microphoneNeedsHttps } from '../../lib/voice/microphone';
import { useShortcutStatus } from '../../lib/voice/shortcutStatus';
import { useVoiceOutAvailable } from '../../lib/voice/voiceOut';
import { useVoiceAvailable, useVoiceSetup } from '../../lib/voice/voiceSetup';
import { isWebMode } from '../../lib/web/bridge';
import { overPlainHttp } from '../../lib/web/plainHttp';
import { VoiceSetupHost } from '../../components/orchestrator/VoiceSetupLine';
import { VoicePicker } from '../Artifacts/VoicePicker';
import { useTouch } from '../../lib/phone';
import { ComboRecorder } from './ComboRecorder';
import type { SuggestedRowProps } from './autopilotRows';
import { H1, Pills, Rd, Row, Sec, describedBy, fullOnPhone, inp, inpInvalid, outlineBtn, savePatch } from './ui';

type O = Settings['orchestrator'];

const save = (patch: Partial<Record<keyof O, unknown>>) => savePatch({ orchestrator: patch });

export const ORCHESTRATOR_CLIS: ReadonlyArray<{ value: AgentProvider; label: string }> = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'antigravity', label: 'Antigravity' },
];

/** Claude Code aliases, fastest first (the service passes the alias to the CLI). */
const CLAUDE_MODELS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'haiku', label: 'Haiku: answers fastest' },
  { value: 'sonnet', label: 'Sonnet: fast and capable' },
  { value: 'opus', label: 'Opus: slower, most capable' },
  { value: 'fable', label: 'Fable' },
];

/** The model a CLI starts on when the person picks it: Sonnet, or the other CLI's own default. */
export function defaultOrchestratorModel(provider: AgentProvider): string {
  return provider === 'codex' ? CODEX_DEFAULT_MODEL : provider === 'antigravity' ? AGY_DEFAULT_MODEL : 'sonnet';
}

const EFFORTS: ReadonlyArray<{ value: Effort; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'X-High' },
  { value: 'max', label: 'Max' },
];

const PRESENTATIONS: ReadonlyArray<{ value: OrchestratorPresentation; label: string }> = [
  { value: 'drive', label: 'Drive' },
  { value: 'background', label: 'Background' },
];

const SPEEDS: ReadonlyArray<{ value: OrchestratorDriveSpeed; label: string }> = [
  { value: 'slow', label: 'Slow' },
  { value: 'normal', label: 'Normal' },
  { value: 'fast', label: 'Fast' },
];

const TAP_SENDS: ReadonlyArray<{ value: OrchestratorTapSend; label: string }> = [
  { value: 'pause', label: 'When I pause' },
  { value: 'press', label: 'When I press again' },
];

const ANNOUNCE_SCOPES: ReadonlyArray<{ value: OrchestratorAnnounceScope; label: string }> = [
  { value: 'needed', label: 'What matters now' },
  { value: 'all', label: 'Everything' },
];

const VOICE_MODES: ReadonlyArray<{ value: OrchestratorVoiceMode; label: string; desc: string }> = [
  { value: 'local', label: 'On this computer', desc: 'Speech-to-text and the Kokoro voice run on this computer. No audio leaves it.' },
  { value: 'openai-realtime', label: ORCHESTRATOR_REALTIME_LABELS['openai-realtime'], desc: 'The fastest conversation, on your own OpenAI API key.' },
  { value: 'gemini-live', label: ORCHESTRATOR_REALTIME_LABELS['gemini-live'], desc: 'The fastest conversation, on your own Gemini API key.' },
];

/** The local mode in web mode: the server's own models. */
const SERVER_VOICE = { label: 'On the server', desc: 'Speech-to-text and the Kokoro voice run on your oIDE server. Audio goes only between it and your browser.' };

/** The on-device speech-to-text models, smallest first, with their download sizes (`STT_MODELS`, voice-in). */
const STT_HINT: Record<OrchestratorSttModel, string> = { 'whisper-tiny': 'fastest', 'whisper-base': 'balanced', 'whisper-small': 'most accurate' };
export const STT_CHOICES: ReadonlyArray<{ value: OrchestratorSttModel; label: string; size: string }> = ORCHESTRATOR_STT_MODELS.map((id) => ({
  value: id,
  label: `${STT_MODELS[id].label}: ${STT_HINT[id]}`,
  size: formatModelSize(STT_MODELS[id].bytes),
}));

/** "Pause before sending" (`tapPauseMs`), in ms. */
const TAP_PAUSES = [900, 2000, 3000, 5000, 10_000];

const isCloud = (m: OrchestratorVoiceMode): m is OrchestratorRealtimeProvider => m !== 'local';

/** A cloud provider's model or voice name, as `OrchestratorSettings` accepts it (an identifier). */
const realtimeNameOk = (v: string) => OrchestratorSettings.shape.realtimeModel.safeParse(v).success;

/**
 * Settings › Orchestrator (ADR 0059, wiki orchestrator.md): the agent the person talks to. Every control saves its own
 * `orchestrator.*` key on change; the on/off switch also starts or stops the service, and a cloud voice mode needs its
 * key stored first (`orchestrator.setRealtimeKey`, `safeStorage` in main; the key never comes back). In web mode the texts
 * say where the audio goes and where the key is kept: on the server.
 */
export function OrchestratorSection({ settings }: { settings: Settings }) {
  const o = settings.orchestrator;
  const status = useOrchestrator((s) => s.status);
  const voice = useVoiceAvailable();
  const speaks = useVoiceOutAvailable();
  const web = isWebMode();
  const keys = status?.realtimeKeys ?? { 'openai-realtime': false, 'gemini-live': false };
  // A cloud mode picked without a stored key: shown (with its key field) but not saved until the key is.
  const [pending, setPending] = useState<OrchestratorRealtimeProvider | null>(null);
  const shownMode: OrchestratorVoiceMode = pending ?? o.voiceMode;
  const speakingMode: OrchestratorVoiceMode = voice ? shownMode : 'local';
  // A tap that ends with the next press is transcribed by the speech model here in every voice mode.
  const transcribesHere = shownMode === 'local' || o.tapSend === 'press';

  useEffect(() => {
    void useOrchestrator.getState().refresh();
  }, []);
  // Both models' state follows the speech model size and the voice mode (main reads them from settings).
  useEffect(() => {
    void useVoiceSetup.getState().refresh();
  }, [o.sttModel, o.voiceMode]);

  const setEnabled = async (on: boolean) => {
    if (!(await save({ enabled: on }))) return;
    try {
      useOrchestrator.getState().setStatus(await oide.invoke(on ? 'orchestrator.start' : 'orchestrator.stop', undefined));
    } catch (err) {
      toast(`Could not ${on ? 'start' : 'stop'} the orchestrator: ${ipcErrorMessage(err)}`, 'error');
    }
  };

  const pickMode = (mode: OrchestratorVoiceMode) => {
    if (isCloud(mode) && !keys[mode]) {
      setPending(mode);
      return;
    }
    setPending(null);
    if (mode !== o.voiceMode) void save({ voiceMode: mode });
  };

  return (
    <>
      <H1>Orchestrator</H1>
      <Rd>
        The orchestrator is the one agent you talk to, {voice ? 'by voice or by typing' : 'by typing'}, to run oIDE for you: it starts agents, opens designs, moves cards and answers for you{o.bypassApprovals ? ' without asking' : ' after a countdown you can cancel'}.
        It runs on your own agent CLI.
      </Rd>

      <Row title="Orchestrator" desc={o.enabled ? 'On: it is ready in the top bar. Turning it off stops it; its conversation is kept for next time.' : 'Off. Turn it on here, or type to it: its button is in the top bar.'}>
        {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} checked={o.enabled} onChange={(v) => void setEnabled(v)} />}
      </Row>
      {/* Turned on with local voice and a model missing: the one offer to download both, and its progress. */}
      <VoiceSetupHost className="mt-2" />
      <Rd className="block mt-2">The orchestrator does not count toward Max running, but the agents it starts do.</Rd>

      <Sec>Agent</Sec>
      <Row title="CLI" desc="The agent CLI it runs on: your own, with your own sign-in. Another CLI starts a new session once the running turn ends; your messages stay on screen, and it is told where you were.">
        {({ titleId, descId }) => (
          <select
            aria-labelledby={titleId}
            aria-describedby={descId}
            className={inp}
            value={o.provider}
            onChange={(e) => {
              const provider = e.target.value as AgentProvider;
              void save({ provider, model: defaultOrchestratorModel(provider) });
            }}
          >
            {ORCHESTRATOR_CLIS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row title="Model" desc="A faster model answers sooner. It plans and talks; the agents it starts do the work on their own models. A new model applies from your next request.">
        {({ titleId, descId }) => <ModelSelect provider={o.provider} model={o.model} labelledBy={titleId} describedById={descId} />}
      </Row>
      <Row title="Effort" desc={o.provider === 'claude' ? 'Lower effort answers sooner. A new effort applies from your next request.' : `Only Claude Code takes this. ${o.provider === 'codex' ? 'Codex' : 'Antigravity'} uses its own effort.`}>
        {({ titleId, descId }) => (
          <select aria-labelledby={titleId} aria-describedby={descId} className={inp} value={o.effort} onChange={(e) => void save({ effort: e.target.value })}>
            {EFFORTS.map((e) => (
              <option key={e.value} value={e.value}>
                {e.label}
              </option>
            ))}
          </select>
        )}
      </Row>

      <Sec>How it works</Sec>
      <Row
        title="By default"
        desc={
          <>
            Drive takes over the window so you can watch each step; once you click or type, the window is yours and it goes on in the background. Background works without moving the window. You can also say &ldquo;in the background&rdquo; or
            &ldquo;show me&rdquo; in a request.
          </>
        }
      >
        {() => <Pills label="Default way of working" options={PRESENTATIONS} value={o.presentation} onChange={(v) => void save({ presentation: v })} />}
      </Row>
      <Row title="Drive speed" desc="How fast drive mode moves between screens and highlights each change.">
        {() => <Pills label="Drive speed" options={SPEEDS} value={o.driveSpeed} onChange={(v) => void save({ driveSpeed: v })} />}
      </Row>

      {voice ? (
        <>
          <Sec>Voice mode</Sec>
          <VoiceModeRadios value={shownMode} web={web} onChange={pickMode} />
          {isCloud(shownMode) && (
            <CloudVoice
              provider={shownMode}
              web={web}
              stored={keys[shownMode]}
              o={o}
              onKeySaved={() => {
                setPending(null);
                void save({ voiceMode: shownMode });
              }}
              onKeyRemoved={() => {
                setPending(null);
                if (o.voiceMode === shownMode) void save({ voiceMode: 'local' });
              }}
            />
          )}

          <Sec>Listening</Sec>
          {web && (
            <Rd className="block mt-2">
              Your browser sends what the microphone hears to your oIDE server while it listens.{' '}
              {isCloud(shownMode) ? `The server passes your requests on to ${ORCHESTRATOR_REALTIME_LABELS[shownMode]} and stores no audio.` : 'It is turned into text there and is not stored.'}
            </Rd>
          )}
          {web && microphoneNeedsHttps() && (
            <p role="note" className="m-0 mt-2 p-3 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45] text-ink-2">
              {VOICE_PRESS_LINES['mic-needs-https']} Typing works here.
            </p>
          )}
          <PushToTalkRow value={o.pushToTalk} web={web} />
          <Row
            title="When I tap to talk, send"
            desc={
              o.tapSend === 'press'
                ? `Pauses do not send: press the shortcut again to send, or Esc to cancel. It stops by itself after ${VOICE_DICTATION_QUIET_MS / 60_000} minutes without speech, or ${VOICE_MESSAGE_MAX_MS / 60_000} minutes in all.${isCloud(shownMode) ? ` What you say after a tap is turned into text on ${web ? 'the server' : 'this computer'}, with the speech model below.` : ''} Holding the shortcut still sends when you let go.`
                : 'A tapped request is sent at your first pause. Choose “When I press again” to think aloud or dictate for minutes. Holding the shortcut sends when you let go.'
            }
          >
            {() => <Pills label="When I tap to talk, send" options={TAP_SENDS} value={o.tapSend} onChange={(v) => void save({ tapSend: v })} />}
          </Row>
          {shownMode === 'local' && o.tapSend === 'pause' && <TapPauseRow value={o.tapPauseMs} early={o.startOnPartial} />}
          <Row
            title="Wake word"
            desc={
              web
                ? 'Say “Hey oIDE” to start listening, without pressing a key. While this is on, your microphone stays open and its audio is streamed to your oIDE server all the time. Only the tab you used last listens.'
                : 'Say “Hey oIDE” to start listening, without pressing a key. With voice on this computer only; it is heard there and nowhere else.'
            }
          >
            {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} checked={o.wakeWord} onChange={(v) => void save({ wakeWord: v })} />}
          </Row>
          <MicrophoneRow id={o.microphoneId} label={o.microphoneLabel} />
          {transcribesHere && (
            <Row
              title="Spoken language"
              desc="The language you speak to it. English works best; quality differs between languages. Spoken replies, “Hey oIDE” and “cancel” stay in English."
            >
              {({ titleId, descId }) => (
                <select aria-labelledby={titleId} aria-describedby={descId} className={inp} value={o.sttLanguage} onChange={(e) => void save({ sttLanguage: e.target.value })}>
                  {STT_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.name}
                    </option>
                  ))}
                </select>
              )}
            </Row>
          )}
          {transcribesHere && (
            <Row title="Speech model" desc={`Smaller is faster, larger is more accurate. It downloads once and runs only on ${web ? 'your oIDE server' : 'this computer'}.`}>
              {({ titleId, descId }) => (
                <select aria-labelledby={titleId} aria-describedby={descId} className={inp} value={o.sttModel} onChange={(e) => void save({ sttModel: e.target.value })}>
                  {STT_CHOICES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label} ({m.size})
                    </option>
                  ))}
                </select>
              )}
            </Row>
          )}
          {transcribesHere && <ModelStateRow model="stt" title={web ? 'Speech model on the server' : 'Speech model on this computer'} />}
          <Row title="Start working before I finish talking" desc="Sends a clearly complete request before your pause ends, so the answer comes sooner. It may sometimes start on half a sentence.">
            {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} checked={o.startOnPartial} onChange={(v) => void save({ startOnPartial: v })} />}
          </Row>
        </>
      ) : (
        <>
          <Sec>Voice</Sec>
          <Rd className="block mt-2">Talking to the orchestrator is not available here. Type to it in its panel.</Rd>
        </>
      )}
      {speaks && (
        <>
          <Sec>Speaking</Sec>
          {web && (
            <Rd className="block mt-2">
              {speakingMode === 'local'
                ? 'The voice model is stored and runs on the server. The server sends its audio to your browser, which plays it in the tab you used last.'
                : `The server passes the voice of ${ORCHESTRATOR_REALTIME_LABELS[speakingMode]} on to your browser, which plays it in the tab you talked in.`}
            </Rd>
          )}
          <Row
            title="Speak replies"
            desc={`${speakingMode === 'local' ? 'Off: replies are shown in its panel and not spoken.' : `Replies are spoken by ${ORCHESTRATOR_REALTIME_LABELS[speakingMode]} in its own voice.`} The bell in the status bar pauses its voice for a while.`}
          >
            {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} checked={o.speakReplies} onChange={(v) => void save({ speakReplies: v })} />}
          </Row>
          {speakingMode === 'local' && o.speakReplies && (
            <div className="py-3.5 border-b border-line-6">
              <VoicePicker value={o.voice ?? { id: DEFAULT_VIDEO_VOICE, speed: 1 }} onChange={(voice) => void save({ voice })} />
            </div>
          )}
          {speakingMode === 'local' && <ModelStateRow model="tts" title={web ? 'Voice model on the server' : 'Voice model on this computer'} />}
        </>
      )}

      <Sec id={settingsAnchorId('orchestrator-approvals')}>Approvals</Sec>
      <BypassRow on={o.bypassApprovals} />
      <CountdownRow value={o.confirmSeconds} bypassed={o.bypassApprovals} />

      <Sec>Events</Sec>
      <OrchestratorAnnounceSwitch settings={settings} />
      <AnnounceScopeRow scope={o.announceScope} on={o.announceEvents} />
    </>
  );
}

/**
 * One on-device model (Listening: the speech model of `sttModel`; Speaking: the Kokoro voice): Downloaded with Remove,
 * or Not downloaded with Download (its size, from the model tables), or its download's progress with Cancel. Choosing
 * a speech model size that is not downloaded shows its Download here at once.
 */
export function ModelStateRow({ model, title }: { model: 'stt' | 'tts'; title: string }) {
  const status = useVoiceSetup((s) => s.status);
  const m: VoiceModelStatus | VoiceOutModelStatus | undefined = model === 'stt' ? status?.stt : status?.tts;
  const available = useVoiceOutAvailable();
  const web = isWebMode();
  if (!status || !(model === 'stt' ? status.available : available) || !m) return null;
  const v = useVoiceSetup.getState();
  const size = formatModelSize(m.bytes);
  const name = model === 'stt' ? m.label : KOKORO_MODEL.label;
  const pct = m.download?.total ? Math.floor((m.download.received / m.download.total) * 100) : 0;
  return (
    <Row title={title} desc={`${name}, from Hugging Face. Remove it to free ${size}; voice needs it again to work ${web ? 'on the server' : 'on this computer'}.`} error={m.error}>
      {({ titleId }) =>
        m.download ? (
          <span className="flex items-center gap-2 text-[12.5px] text-ink-2" aria-labelledby={titleId}>
            Downloading {pct}%
            <button type="button" className={outlineBtn} onClick={() => void v.cancelDownload(model)}>
              Cancel
            </button>
          </span>
        ) : m.installed ? (
          <span className="flex items-center gap-2 text-[12.5px] text-ink-2">
            <span>Downloaded</span>
            <button type="button" className={outlineBtn} aria-label={`Remove the ${name} (${size})`} onClick={() => void v.remove(model)}>
              Remove
            </button>
          </span>
        ) : (
          <span className="flex items-center gap-2 text-[12.5px] text-ink-3">
            <span>Not downloaded ·</span>
            <button type="button" className={outlineBtn} aria-label={`Download the ${name} (${size})`} disabled={!!status.download} onClick={() => void v.download(model)}>
              Download ({size})
            </button>
          </span>
        )
      }
    </Row>
  );
}

/** "Tell me when agents finish or need me" (`orchestrator.announceEvents`, on by default). */
export function OrchestratorAnnounceSwitch({ settings, desc, badge }: Omit<SuggestedRowProps, 'onSaved'>) {
  return (
    <Row
      title="Tell me when agents finish or need me"
      desc={desc ?? 'oIDE tells the orchestrator when an agent finishes or fails, needs you (a permission, a question, Auto mode stopped it), when work is Verified, sent back or merged, and when CI fails on main. It says what is worth hearing in one sentence. Needs you goes at once; the rest is grouped.'}
      badge={badge}
    >
      {({ titleId, descId }) => (
        <Toggle
          aria-labelledby={titleId}
          aria-describedby={descId}
          checked={settings.orchestrator.announceEvents}
          onChange={(v) => void savePatch({ orchestrator: { announceEvents: v } })}
        />
      )}
    </Row>
  );
}

/** How much of it starts a turn (`orchestrator.announceScope`); off with the switch above. */
function AnnounceScopeRow({ scope, on }: { scope: OrchestratorAnnounceScope; on: boolean }) {
  return (
    <Row
      setting="orchestrator.announceScope"
      title="What it is told at once"
      desc={
        !on
          ? 'Not used while “Tell me when agents finish or need me” is off.'
          : scope === 'all'
            ? 'It hears every event of every agent as it happens. Each notice is a turn that uses your plan.'
            : 'It hears at once what needs you or went wrong, and every step of work it started or wrote to. Other agents’ routine steps (finished, sent back, Verified, merged) wait for your next message and start no turn.'
      }
    >
      {({ titleId, descId }) => (
        <select
          aria-labelledby={titleId}
          aria-describedby={descId}
          className={inp}
          disabled={!on}
          value={scope}
          onChange={(e) => void save({ announceScope: e.target.value as OrchestratorAnnounceScope })}
        >
          {ANNOUNCE_SCOPES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      )}
    </Row>
  );
}

function ModelSelect({ provider, model, labelledBy, describedById }: { provider: AgentProvider; model: string; labelledBy: string; describedById?: string | undefined }) {
  const codexModels = useCodex((s) => s.info?.models);
  const agyModels = useAgy((s) => s.info?.models);
  const listed: ReadonlyArray<{ value: string; label: string }> =
    provider === 'claude'
      ? CLAUDE_MODELS
      : [
          { value: defaultOrchestratorModel(provider), label: provider === 'codex' ? 'Codex’s default' : 'Antigravity’s default' },
          ...((provider === 'codex' ? codexModels : agyModels) ?? []).map((m: CliModel) => ({ value: m.id, label: m.label })),
        ];
  const missing = !listed.some((m) => m.value === model);
  return (
    <select aria-labelledby={labelledBy} aria-describedby={describedById} className={inp} value={model} onChange={(e) => void save({ model: e.target.value })}>
      {missing && <option value={model}>{model}</option>}
      {listed.map((m) => (
        <option key={m.value} value={m.value}>
          {m.label}
        </option>
      ))}
    </select>
  );
}

function VoiceModeRadios({ value, web, onChange }: { value: OrchestratorVoiceMode; web: boolean; onChange(mode: OrchestratorVoiceMode): void }) {
  return (
    <div role="radiogroup" aria-label="Voice mode" className="flex flex-col gap-1 mt-2">
      {VOICE_MODES.map((m) => {
        const id = `orch-voice-${m.value}`;
        const { label, desc } = web && m.value === 'local' ? SERVER_VOICE : m;
        return (
          <label key={m.value} htmlFor={id} className={cn('flex items-start gap-2.5 px-3 py-2.5 rounded-lg border cursor-pointer', value === m.value ? 'border-line-3 bg-selected' : 'border-line-2 bg-transparent hover:bg-raised')}>
            <input id={id} type="radio" name="orch-voice-mode" className="accent-accent mt-[3px]" checked={value === m.value} onChange={() => onChange(m.value)} aria-describedby={`${id}-d`} />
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

/** A cloud voice mode: the notice, the person's own key (masked once stored, with Remove), the model and the voice. */
function CloudVoice({ provider, web, stored, o, onKeySaved, onKeyRemoved }: { provider: OrchestratorRealtimeProvider; web: boolean; stored: boolean; o: O; onKeySaved(): void; onKeyRemoved(): void }) {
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
    <div className="mt-2 flex flex-col">
      <div role="note" className="mt-1 p-3 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45] text-ink-2">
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
                if (value.length < 8) return;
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
              <button type="submit" className={outlineBtn} disabled={busy || key.trim().length < 8}>
                Save key
              </button>
            </form>
          )
        }
      </Row>
      <RealtimeNameRow title="Model" field="realtimeModel" value={o.realtimeModel} desc={`The ${name} model. Empty uses ${vendor}’s default.`} />
      <RealtimeNameRow title="Voice" field="realtimeVoice" value={o.realtimeVoice} desc={`The ${name} voice that speaks replies. Empty uses ${vendor}’s default.`} />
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
    void save({ [field]: v === '' ? null : v });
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

/** `web`: a browser page hears keys only while it has the focus, so nothing is said about other apps. */
function PushToTalkRow({ value, web }: { value: string; web: boolean }) {
  const mac = keymap.mac;
  const touch = useTouch();
  const [recording, setRecording] = useState<{ combo?: string } | null>(null);
  const status = useShortcutStatus((s) => s.status);
  // A result for the shortcut before this one says nothing about it.
  const state = status?.combo === value ? status.state : undefined;
  const onlyInside = state === 'taken' || state === 'unusable';
  return (
    <Row
      title="Push to talk"
      desc={
        <>
          In oIDE, hold it to talk and let go to send, or tap it to start and again to stop.{!onlyInside && !web && ' From another app, each press starts or stops listening.'}
          {touch && ' Without a keyboard, tap the microphone button at the top right: once to talk, again to send.'}
          <span role="status" className={cn('block text-warn', onlyInside && 'mt-1')}>
            {state === 'taken' &&
              `${comboLabel(value, mac)} is used by another app, so push to talk works only inside oIDE. Choose another shortcut, or free it in that app: oIDE tries again each time you leave oIDE.`}
            {state === 'unusable' &&
              `${comboLabel(value, mac)} can’t be used from other apps, so push to talk works only inside oIDE. To talk from other apps, choose ${mac ? '⌘, Ctrl or ⌥' : 'Ctrl or Alt'} with a letter, a digit, Space or a function key.`}
          </span>
        </>
      }
    >
      {({ titleId }) =>
        recording ? (
          <ComboRecorder
            title="Push to talk"
            titleId={titleId}
            combo={recording.combo}
            mac={mac}
            onCombo={(combo) => setRecording({ combo })}
            onSave={(combo) => {
              setRecording(null);
              void save({ pushToTalk: combo });
            }}
            onCancel={() => setRecording(null)}
            testId="record-push-to-talk"
          />
        ) : (
          <span className="flex items-center gap-1.5">
            <Kbd className="text-[12px] px-2 py-0.5">{comboLabel(value, mac)}</Kbd>
            <button type="button" className={outlineBtn} aria-label="Change shortcut for Push to talk" onClick={() => setRecording({})}>
              Change
            </button>
          </span>
        )
      }
    </Row>
  );
}

/**
 * How long a tapped request waits in quiet before it is sent (`tapPauseMs`). Local voice only: a cloud provider decides
 * itself when a turn ends. `early`: "Start working before I finish talking" is on, which can send before this wait is over.
 */
function TapPauseRow({ value, early }: { value: number; early: boolean }) {
  // A value set another way (the orchestrator itself, the settings file) shows as it is.
  const choices = TAP_PAUSES.includes(value) ? TAP_PAUSES : [...TAP_PAUSES, value].sort((a, b) => a - b);
  return (
    <Row
      title="Pause before sending"
      desc={`After you tap to talk, how long you can be quiet before it sends. Press again to send at once.${early ? ' “Start working before I finish talking” is on, so a complete sentence can be sent sooner.' : ''}`}
    >
      {({ titleId, descId }) => (
        <select aria-labelledby={titleId} aria-describedby={descId} className={inp} value={value} onChange={(e) => void save({ tapPauseMs: Number(e.target.value) })}>
          {choices.map((n) => (
            <option key={n} value={n}>
              {n / 1000} seconds
            </option>
          ))}
        </select>
      )}
    </Row>
  );
}

/** The audio inputs the system lists (its `default` alias included), or null until they are listed. */
function useMicrophones(): ListedMicrophone[] | null {
  const [devices, setDevices] = useState<ListedMicrophone[] | null>(null);
  useEffect(() => {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!md?.enumerateDevices) return;
    let live = true;
    const load = () => void listMicrophones().then((all) => live && setDevices(all));
    load();
    md.addEventListener?.('devicechange', load);
    return () => {
      live = false;
      md.removeEventListener?.('devicechange', load);
    };
  }, []);
  return devices;
}

/** The chosen microphone by name, also while it is not connected (then with the one used meanwhile). */
function MicrophoneRow({ id, label }: { id: string | undefined; label: string | undefined }) {
  const listed = useMicrophones();
  const mics = realMicrophones(listed ?? []);
  const pick = chooseMicrophone({ id, label }, listed ?? []);
  // Under a new id, the device with its name is the chosen one: the next press saves the id.
  const value = pick.kind === 'chosen' ? pick.deviceId : (id ?? '');
  const name = label ?? 'Your chosen microphone';
  const used = pick.kind === 'fallback' ? (pick.label ?? 'the system default') : null;
  const ambiguous = pick.kind === 'fallback' && pick.reason === 'ambiguous';
  return (
    <Row
      title="Microphone"
      desc={
        <>
          The microphone it listens with.
          {used && (
            <span className="block mt-1 text-warn">
              {ambiguous ? `More than one connected microphone is called ${name}, so pick yours. Until then` : `${name} isn’t connected. Until it is back,`} it listens with {used}.
            </span>
          )}
        </>
      }
    >
      {({ titleId, descId }) => (
        <select
          aria-labelledby={titleId}
          aria-describedby={descId}
          className={cn(inp, 'max-w-[280px]')}
          value={value}
          onChange={(e) => {
            const picked = mics.find((m) => m.deviceId === e.target.value);
            void save({ microphoneId: picked?.deviceId ?? null, microphoneLabel: (picked && microphoneName(picked.label)) || null });
          }}
        >
          <option value="">System default</option>
          {id && pick.kind !== 'chosen' && (
            <option value={id}>
              {name}
              {pick.kind === 'fallback' && !ambiguous && ' (not connected)'}
            </option>
          )}
          {mics.map((m, i) => (
            <option key={m.deviceId} value={m.deviceId}>
              {m.label || `Microphone ${i + 1}`}
            </option>
          ))}
        </select>
      )}
    </Row>
  );
}

const { min: MIN_S, max: MAX_S } = ORCHESTRATOR_CONFIRM_SECONDS;

/** Whole seconds from 3 to 15, or null for anything else (refused, not saved). */
export function parseCountdown(text: string): number | null {
  if (!/^\d{1,2}$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= MIN_S && n <= MAX_S ? n : null;
}

/**
 * Bypass all permissions (`bypassApprovals`, ADR 0063): only the person changes it, here. The warning is part of the
 * description, so a screen reader hears it with the switch.
 */
function BypassRow({ on }: { on: boolean }) {
  return (
    <Row
      title="Bypass all permissions"
      desc={
        <>
          When this is on, the orchestrator merges, pushes, deletes, approves cards and answers other agents&rsquo; prompts without asking you or counting down. Agents it starts keep their own permission mode.
          {on && (
            <span className="block mt-1 text-warn">
              Text from agents, cards and files can influence what it does, and you get no chance to cancel a step. These still wait for you: its questions, its own edits to protected files,
              sign-in and oIDE&rsquo;s confirmation dialogs.
            </span>
          )}
        </>
      }
    >
      {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} checked={on} onChange={(v) => void save({ bypassApprovals: v })} />}
    </Row>
  );
}

/** `bypassed`: Bypass all permissions is on, so no countdown runs; the saved number shows, disabled, and is kept. */
function CountdownRow({ value, bypassed }: { value: number; bypassed: boolean }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value, bypassed]);
  const parsed = parseCountdown(draft);
  const bad = parsed === null && !bypassed;
  const commit = () => {
    if (parsed !== null && parsed !== value) void save({ confirmSeconds: parsed });
  };
  return (
    <Row
      title="Countdown"
      desc={
        bypassed
          ? 'Not used while Bypass all permissions is on. Your number is kept for when you turn it off.'
          : `Before a risky step (merging, deleting, stopping agents, answering for you) the orchestrator says what it will do and waits this long; say “cancel” or press Cancel to stop it. ${MIN_S} to ${MAX_S} seconds.`
      }
      error={bad ? `Choose ${MIN_S} to ${MAX_S} seconds.` : undefined}
    >
      {({ titleId, descId, errorId }) => (
        <span className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <input
            type="number"
            min={MIN_S}
            max={MAX_S}
            step={1}
            aria-labelledby={titleId}
            aria-describedby={describedBy(descId, errorId)}
            aria-invalid={bad || undefined}
            className={cn(inp, 'w-[72px]', bad && inpInvalid)}
            disabled={bypassed}
            value={bypassed ? String(value) : draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
            }}
          />
          seconds
        </span>
      )}
    </Row>
  );
}
