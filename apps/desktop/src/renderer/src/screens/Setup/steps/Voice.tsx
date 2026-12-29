import { useEffect, useId, type ReactNode } from 'react';
import { AGENT_PROVIDER_LABELS, ORCHESTRATOR_REALTIME_LABELS, STT_LANGUAGES, VIDEO_VOICES, VOICE_PRESS_LINES, formatModelSize, type OrchestratorSettings, type OrchestratorVoiceMode, type VoiceSetupStatus } from '@oide/protocol';
import { Badge, Button, cn } from '@oide/ui';
import { OrchestratorOrb } from '../../../components/orchestrator/OrchestratorOrb';
import { OrchestratorStopNotice, type OtherCli } from '../../../components/orchestrator/OrchestratorStopNotice';
import { useSetupFacts } from '../../../lib/setup/facts';
import { agentsUsable, orchestratorCli, voicePercent } from '../../../lib/setup/steps';
import { microphoneNeedsHttps } from '../../../lib/voice/microphone';
import { useVoiceAvailable, useVoiceSetup } from '../../../lib/voice/voiceSetup';
import { isWebMode } from '../../../lib/web/bridge';
import { useOrchestrator } from '../../../stores/orchestrator';
import { navigate } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useVoiceOnPage } from '../../../components/orchestrator/voiceOnPage';
import { VOICE_SAMPLES, useSamplePlayer } from '../../Artifacts/VoicePicker';
import { CloudVoice } from '../../Settings/CloudVoice';
import { isCloudMode, useVoiceMode } from '../../Settings/VoiceMode';
import { CLAUDE_MODELS, defaultOrchestratorModel } from '../../Settings/orchestratorModels';
import { StepIntro } from '../StepIntro';
import { VoiceTry } from './VoiceTry';
import { cancelVoice, chooseTalking, chooseTyping, orchestratorRuns, setUpVoice, startOnOther, switchOnCloud, useVoiceSwitch } from './voiceSwitch';

/** Where voice runs, or no voice. */
type Choice = OrchestratorVoiceMode | 'type';

const CARD = 'mt-4 px-4 py-3.5 rounded-[10px] border border-line-2 bg-card';
const WARN = 'mt-4 px-3.5 py-3 rounded-[10px] border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45] text-ink-2';
const SMALL = 'text-[12.5px] leading-[1.45] text-ink-3';

const NO_CLI = 'Add an agent CLI first';

/** Step 3 of setup: the orchestrator, and talking to it (wiki setup.md › Voice). `voiceSwitch.ts` switches it on and off. */
export default function Voice() {
  const o = useSettings((s) => s.settings?.orchestrator);
  // The large circle to talk to takes its place.
  const trying = useVoiceOnPage((s) => s.on);
  return (
    <>
      <div className="flex items-center gap-6">
        <div className="flex-1 min-w-0">
          <StepIntro title="Talk to oIDE">oIDE works best when you talk to it. The orchestrator is the one agent you speak to: it starts the others, opens designs, moves cards, and tells you when something needs you.</StepIntro>
        </div>
        {!trying && (
          <span className="phone:hidden">
            <OrchestratorOrb look="idle" size={72} />
          </span>
        )}
      </div>
      {o && <VoiceChoice o={o} />}
    </>
  );
}

function VoiceChoice({ o }: { o: OrchestratorSettings }) {
  const facts = useSetupFacts();
  const { busy, choosing, failed } = useVoiceSwitch();
  const voice = facts.voice;
  const state = useOrchestrator((s) => s.status?.state);
  const mode = useVoiceMode(o.voiceMode);
  const available = useVoiceAvailable();
  const web = isWebMode();
  const typing = choosing ? choosing === 'type' : facts.setup?.voice === 'type';
  const shown: Choice = typing ? 'type' : mode.shown;

  useEffect(() => {
    void useOrchestrator.getState().refresh();
  }, []);
  // The models' state follows the speech model and the voice mode (main reads them from settings).
  useEffect(() => {
    void useVoiceSetup.getState().refresh();
  }, [o.sttModel, o.voiceMode]);

  const off = agentsUsable(facts) === false ? NO_CLI : undefined;
  // The CLI in Settings cannot start here and another one can: the orchestrator runs on that one, on its own default model.
  const provider = orchestratorCli(facts, o.provider);
  const model = provider === o.provider ? o.model : defaultOrchestratorModel(provider);
  const cli = provider === o.provider ? {} : { provider, model };
  const other = provider === o.provider ? undefined : { provider, start: () => startOnOther(cli) };

  const here = isCloudMode(mode.shown) ? mode.stored && o.voiceMode === mode.shown : !!voice?.stt.installed && voice.tts.installed && !voice.download && !voice.error;
  // Also after its CLI stopped: what was said stays, with the reason below it.
  const running = o.enabled && !busy && !failed && (orchestratorRuns(true, state) || state === 'error');
  if (available && !typing && here && running && !(web && microphoneNeedsHttps())) return <VoiceTry o={o} web={web} other={other} onType={() => void chooseTyping(cli)} />;

  const pick = (choice: Choice) => {
    if (choice === 'type') return void chooseTyping(cli);
    if (typing) void chooseTalking();
    mode.pick(choice);
  };
  const orchestrator = <OrchestratorPart on={o.enabled} runsOn={`Runs on ${AGENT_PROVIDER_LABELS[provider]}, with ${modelName(provider, model)}.`} />;

  return (
    <>
      {off && <NoCli found={Object.values(facts.clis).some((c) => c.info?.found)} />}
      <Choices value={shown} web={web} voice={facts.voice} available={available} busy={busy} off={off} onPick={pick} />
      {!available && <p className={cn('m-0 mt-3', SMALL)}>Talking to the orchestrator is not available here. Type to it in its panel.</p>}
      {available && shown !== 'type' && web && microphoneNeedsHttps() && (
        <p role="note" className={cn('m-0', WARN)}>
          {VOICE_PRESS_LINES['mic-needs-https']} Typing works here.
        </p>
      )}
      {shown === 'type' ? (
        facts.setup?.voice === 'type' && (
          <section aria-label="What gets switched on" className={cn(CARD, 'py-1!')}>
            {orchestrator}
            <Trouble on={o.enabled} other={other} onRetry={() => void chooseTyping(cli)} />
          </section>
        )
      ) : !available ? null : isCloudMode(shown) ? (
        <section aria-label={`${ORCHESTRATOR_REALTIME_LABELS[shown]} key`} className={CARD}>
          <CloudVoice
            provider={shown}
            web={web}
            stored={mode.stored}
            o={o}
            setup={{ off }}
            onKeySaved={() => mode.keySaved((voiceMode) => switchOnCloud({ ...cli, voiceMode }))}
            onKeyRemoved={mode.keyRemoved}
          />
          {mode.stored && <CloudSwitch on={o.enabled} off={off} onSwitchOn={() => void switchOnCloud({ ...cli, ...(o.voiceMode === shown ? {} : { voiceMode: shown }) })} />}
          <Trouble on={o.enabled} other={other} onRetry={() => void switchOnCloud(cli)} />
        </section>
      ) : (
        <LocalVoice o={o} web={web} off={off} orchestrator={orchestrator} other={other} onSetUp={() => void setUpVoice(cli)} />
      )}
    </>
  );
}

/** The model as Settings › Orchestrator names it, without what it is good at. */
function modelName(provider: OrchestratorSettings['provider'], model: string): string {
  if (provider === 'claude') return CLAUDE_MODELS.find((m) => m.value === model)?.label.split(':')[0] ?? model;
  return model === defaultOrchestratorModel(provider) ? 'its default model' : model;
}

/** None can start an agent: missing, or here and signed out. */
function NoCli({ found }: { found: boolean }) {
  return (
    <div role="note" className={WARN}>
      <b className="font-semibold text-warn">The orchestrator needs an agent CLI</b>
      <p className="m-0 mt-1">
        It runs on your own Claude Code, Codex or Antigravity, and none {found ? 'is signed in. Sign in to one' : 'was found. Add one'}, then voice works.
      </p>
      <Button className="mt-3" onClick={() => navigate('setup', { step: 'agents' })}>
        Add an agent
      </Button>
    </div>
  );
}

function Choices({ value, web, voice, available, busy, off, onPick }: { value: Choice; web: boolean; voice: VoiceSetupStatus | null; available: boolean; busy: boolean; off: string | undefined; onPick(choice: Choice): void }) {
  const id = useId();
  const size = voice ? ` ${formatModelSize(voice.stt.bytes + voice.tts.bytes)}, downloaded once.` : '';
  const local = web
    ? { label: 'On the server', desc: `Audio goes only between your oIDE server and your browser.${size}` }
    : { label: 'On this computer', desc: `No audio leaves it.${size}` };
  const options: Array<{ value: Choice; label: string; desc: string; off?: string | undefined }> = [
    ...(available
      ? [
          { value: 'local' as const, ...local },
          { value: 'openai-realtime' as const, label: ORCHESTRATOR_REALTIME_LABELS['openai-realtime'], desc: 'The fastest conversation, on your own OpenAI API key.' },
          { value: 'gemini-live' as const, label: ORCHESTRATOR_REALTIME_LABELS['gemini-live'], desc: 'The fastest conversation, on your own Gemini API key.' },
        ]
      : []),
    // Picking it switches the orchestrator on, so it is off without a CLI as the buttons are.
    { value: 'type', label: 'I’d rather type', desc: 'Switches the orchestrator on without voice. You can add voice later.', off },
  ];
  return (
    <fieldset role="radiogroup" disabled={busy} className="m-0 mt-[22px] p-0 border-0 min-w-0">
      <legend className="p-0 text-[13px] font-semibold">Where should voice run?</legend>
      <div className="grid grid-cols-2 phone:grid-cols-1 gap-2 pt-2.5">
        {options.map((c) => {
          const on = c.value === value;
          const key = `${id}-${c.value}`;
          return (
            <label
              key={c.value}
              title={c.off}
              className={cn(
                'flex items-start gap-2.5 min-w-0 touch:min-h-11 px-3 py-2.5 rounded-[10px] border text-[13px] text-ink cursor-pointer',
                'has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-accent',
                on ? 'border-accent bg-selected-2' : 'border-line-2 bg-card hover:border-line-hover',
                c.off && 'opacity-50 cursor-not-allowed',
              )}
            >
              <input
                type="radio"
                name={id}
                checked={on}
                disabled={!!c.off}
                aria-labelledby={key}
                aria-describedby={`${key}-d`}
                onChange={() => onPick(c.value)}
                className={cn(
                  'appearance-none m-0 mt-px size-3.5 shrink-0 rounded-full border-[1.5px] outline-none cursor-[inherit]',
                  on ? 'border-accent bg-accent shadow-[inset_0_0_0_2.5px_var(--color-selected-2)]' : 'border-ink-4 bg-transparent',
                )}
              />
              <span className="min-w-0">
                <span id={key}>{c.label}</span>
                <span id={`${key}-d`} className="block mt-[3px] text-[12px] leading-[1.45] text-ink-3">
                  {c.desc}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** One button for the orchestrator and both models, then the four parts it is about, each with its state. */
function LocalVoice({ o, web, off, orchestrator, other, onSetUp }: { o: OrchestratorSettings; web: boolean; off: string | undefined; orchestrator: ReactNode; other: OtherCli | undefined; onSetUp(): void }) {
  const voice = useVoiceSetup((s) => s.status);
  const busy = useVoiceSwitch((s) => s.busy);
  const state = useOrchestrator((s) => s.status?.state);
  const downloading = !!voice?.download;
  const here = !!voice && voice.stt.installed && voice.tts.installed;
  const ready = here && !downloading && !voice.error && orchestratorRuns(o.enabled, state);
  const spoken = VIDEO_VOICES.find((v) => v.id === o.voice?.id);
  const language = STT_LANGUAGES.find((l) => l.code === o.sttLanguage)?.name ?? o.sttLanguage;

  return (
    <section aria-label="What gets switched on" className={CARD}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex-1 min-w-[180px] font-semibold">{ready ? 'Voice is ready.' : 'One button switches on all of this'}</span>
        {downloading ? (
          <Button disabled={busy} onClick={() => void cancelVoice()}>
            Cancel
          </Button>
        ) : (
          !ready &&
          !voice?.error && (
            <Button variant="primary" size={32} loading={busy} disabled={!!off || !voice} title={off} onClick={onSetUp}>
              Set up voice{voice && voice.bytes > 0 ? ` (${formatModelSize(voice.bytes)})` : ''}
            </Button>
          )
        )}
      </div>
      {voice?.download && <Progress voice={voice} download={voice.download} />}
      {voice?.error && !downloading && (
        <Problem text={voice.error}>
          <Button loading={busy} disabled={!!off} title={off} onClick={onSetUp}>
            Try again
          </Button>
        </Problem>
      )}
      <Trouble on={o.enabled} other={other} onRetry={onSetUp} />
      <div className="mt-2">
        {orchestrator}
        <Part name="Speech recognition" desc={`${voice ? `${voice.stt.label}, ${formatModelSize(voice.stt.bytes)}. ` : ''}Set to ${language}; ${STT_LANGUAGES.length - 1} other languages in Settings.`}>
          <ModelState voice={voice} part="stt" />
        </Part>
        <Part name="Its voice" desc={`${spoken ? `${spoken.label}, ` : ''}${voice ? `${formatModelSize(voice.tts.bytes)}. ` : ''}${spoken ? `One of ${VIDEO_VOICES.length} voices; pick another in Settings.` : 'Pick a voice in Settings to hear its replies.'}`}>
          {spoken && <Sample voice={spoken} />}
          <ModelState voice={voice} part="tts" />
        </Part>
        <Part name="Microphone" desc={`${o.microphoneLabel ?? 'System default'}. Your ${web ? 'browser' : 'system'} asks the first time you talk.`} />
      </div>
    </section>
  );
}

function Progress({ voice, download }: { voice: VoiceSetupStatus; download: NonNullable<VoiceSetupStatus['download']> }) {
  const percent = voicePercent(voice) ?? 0;
  // Before the first bytes, and once all are here: both engines load and the voice is tried without sound.
  const loading = download.total > 0 && download.received < download.total;
  const part = download.part === 'stt' ? 'speech recognition' : 'speech';
  return (
    <div className="mt-3">
      <div role="progressbar" aria-label="Setting up voice" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1 rounded-full bg-line-4 overflow-hidden">
        <div className="h-full bg-accent motion-safe:transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      <p className={cn('m-0 mt-2', SMALL)}>
        {loading ? `Setting up voice: ${part} · ${formatModelSize(download.received)} of ${formatModelSize(download.total)} (${percent}%).` : 'Getting voice ready.'} You can go on; it finishes by itself.
      </p>
      {/* Said once per part, not at every percent. */}
      <span role="status" className="sr-only">
        {loading ? `Downloading ${part}` : 'Getting voice ready'}
      </span>
    </div>
  );
}

/** A cloud voice whose key is stored: on, or the button that switches it on. */
function CloudSwitch({ on, off, onSwitchOn }: { on: boolean; off: string | undefined; onSwitchOn(): void }) {
  const busy = useVoiceSwitch((s) => s.busy);
  const state = useOrchestrator((s) => s.status?.state);
  return (
    <div className="mt-3">
      {orchestratorRuns(on, state) ? (
        <Badge tone="ok" icon="check">
          The orchestrator is on
        </Badge>
      ) : (
        <Button variant="primary" size={32} loading={busy} disabled={!!off} title={off} onClick={onSwitchOn}>
          Switch on
        </Button>
      )}
    </div>
  );
}

function Problem({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="mt-3 px-3 py-2.5 flex flex-wrap items-center gap-3 rounded-lg border border-bad-line bg-bad-bg text-[12.5px] leading-[1.45] text-ink">
      <p role="alert" className="m-0 flex-1 min-w-[180px] break-words">
        {text}
      </p>
      {children}
    </div>
  );
}

/** Why the orchestrator did not start or stop, or why its CLI stopped after that. */
function Trouble({ on, other, onRetry }: { on: boolean; other: OtherCli | undefined; onRetry(): void }) {
  const { failed, busy } = useVoiceSwitch();
  const status = useOrchestrator((s) => s.status);
  if (failed)
    return (
      <Problem text={`The orchestrator did not ${failed.what}: ${failed.reason}`}>
        <Button loading={busy} onClick={failed.what === 'start' ? onRetry : () => void cancelVoice()}>
          Try again
        </Button>
      </Problem>
    );
  if (!on || busy || status?.state !== 'error') return null;
  return (
    <div className="mt-3">
      <OrchestratorStopNotice status={status} inSetup other={other} />
    </div>
  );
}

/** One line of what gets switched on: its name, what it is, and its state. */
function Part({ name, desc, children }: { name: string; desc: string; children?: ReactNode }) {
  return (
    <div role="group" aria-label={name} className="py-2.5 flex flex-wrap items-start gap-2.5 border-t border-line-6 first:border-t-0">
      <div className="flex-1 min-w-[180px] flex flex-col gap-[3px]">
        <span className="font-semibold">{name}</span>
        <span className={SMALL}>{desc}</span>
      </div>
      {children && <span className="flex items-center gap-2">{children}</span>}
    </div>
  );
}

function OrchestratorPart({ on, runsOn }: { on: boolean; runsOn: string }) {
  const state = useOrchestrator((s) => s.status?.state);
  return (
    <Part name="Orchestrator" desc={runsOn}>
      {orchestratorRuns(on, state) ? (
        <Badge tone="ok" icon="check">
          On
        </Badge>
      ) : (
        <Badge>{on ? 'Not running' : 'Off'}</Badge>
      )}
    </Part>
  );
}

function ModelState({ voice, part }: { voice: VoiceSetupStatus | null; part: 'stt' | 'tts' }) {
  if (!voice) return null;
  const model = voice[part];
  if (model.installed)
    return (
      <Badge tone="ok" icon="check">
        Downloaded
      </Badge>
    );
  return <Badge>{model.download || voice.download?.part === part ? 'Downloading' : 'Not downloaded'}</Badge>;
}

function Sample({ voice }: { voice: (typeof VIDEO_VOICES)[number] }) {
  const { playing, play, stop } = useSamplePlayer();
  return (
    <Button icon={playing ? 'stop' : 'play'} disabled={!VOICE_SAMPLES[voice.id]} aria-label={playing ? `Stop the sample of ${voice.label}` : `Play a sample of ${voice.label}`} onClick={() => (playing ? stop() : play(voice.id))}>
      {playing ? 'Stop' : 'Play a sample'}
    </Button>
  );
}
