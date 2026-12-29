/**
 * Export video…'s voice picker (ExportVideoDialog): every voice of `VIDEO_VOICES` as a radio group, each row with
 * its label, accent and gender and a Play/Stop button for its bundled sample, then the Pace (Slower / Normal /
 * Faster). The samples are `assets/voice-samples/<id>.ogg`, imported through Vite, so they play offline and
 * need only `media-src 'self'`. One sample plays at a time: Play on another row stops the first, and so does
 * closing the dialog (the picker unmounts).
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { VIDEO_VOICE_SPEEDS, VIDEO_VOICES, type VideoExportVoice, type VideoVoice, type VideoVoiceId, type VideoVoiceSpeed } from '@oide/protocol';
import { Icon, SegmentedControl, cn } from '@oide/ui';

/** The bundled samples by voice id (Vite gives each file's URL). */
const SAMPLE_FILES = import.meta.glob('../../assets/voice-samples/*.ogg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
export const VOICE_SAMPLES: Readonly<Partial<Record<VideoVoiceId, string>>> = Object.fromEntries(
  Object.entries(SAMPLE_FILES).map(([path, url]) => [path.split('/').pop()!.replace(/\.ogg$/, ''), url]),
);

const PACE_LABEL: Record<VideoVoiceSpeed, string> = { 0.9: 'Slower', 1: 'Normal', 1.1: 'Faster' };

/** Plays the bundled samples, one at a time; stops when the component that uses it unmounts. Setup's Voice step uses it for one voice. */
export function useSamplePlayer() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<VideoVoiceId | null>(null);
  const stop = () => {
    const a = audio.current;
    audio.current = null;
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
    setPlaying(null);
  };
  const play = (id: VideoVoiceId) => {
    const src = VOICE_SAMPLES[id];
    stop();
    if (!src) return;
    const a = new Audio(src);
    audio.current = a;
    a.addEventListener('ended', () => {
      if (audio.current === a) stop();
    });
    setPlaying(id);
    a.play().catch(() => {
      if (audio.current === a) stop();
    });
  };
  useEffect(() => {
    const ref = audio;
    return () => {
      ref.current?.pause();
      ref.current = null;
    };
  }, []);
  return { playing, play, stop };
}

export interface VoicePickerProps {
  value: VideoExportVoice;
  onChange: (voice: VideoExportVoice) => void;
}

export function VoicePicker({ value, onChange }: VoicePickerProps) {
  const { playing, play, stop } = useSamplePlayer();
  const name = useId();
  const labelId = useId();
  const radios = useRef<Array<HTMLInputElement | null>>([]);

  // Arrow keys move the selection (and focus) through the voices, wrapping, as a radio group does.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!(e.target instanceof HTMLInputElement) || e.target.type !== 'radio') return;
    const keys = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const n = VIDEO_VOICES.length;
    const idx = Math.max(0, VIDEO_VOICES.findIndex((v) => v.id === value.id));
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? (idx + 1) % n : (idx - 1 + n) % n;
    onChange({ ...value, id: VIDEO_VOICES[next]!.id });
    radios.current[next]?.focus();
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <span id={labelId} className="text-[12px] font-semibold text-ink-2">
          Voice
        </span>
        <div role="radiogroup" aria-labelledby={labelId} onKeyDown={onKeyDown} className="flex flex-col rounded-lg border border-line-2 bg-chrome max-h-[240px] overflow-y-auto">
          {VIDEO_VOICES.map((v: VideoVoice, i) => {
            const selected = v.id === value.id;
            const isPlaying = playing === v.id;
            const radioId = `${name}-${v.id}`;
            return (
              <div key={v.id} className={cn('flex items-center gap-2 px-2.5 h-10 touch:h-[45px] border-b border-line last:border-b-0', selected && 'bg-selected')}>
                <input
                  ref={(el) => {
                    radios.current[i] = el;
                  }}
                  id={radioId}
                  type="radio"
                  name={name}
                  value={v.id}
                  checked={selected}
                  tabIndex={selected ? 0 : -1}
                  onChange={() => onChange({ ...value, id: v.id })}
                  className="accent-accent"
                />
                <label htmlFor={radioId} className="flex-1 min-w-0 flex items-baseline gap-2 cursor-pointer touch:min-h-11 touch:items-center">
                  <span className="text-[13px] text-ink">{v.label}</span>
                  {' '}
                  <span className="text-[12px] text-ink-3">
                    {v.accent} · {v.gender}
                  </span>
                </label>
                <button
                  type="button"
                  aria-label={isPlaying ? `Stop the sample of ${v.label}` : `Play a sample of ${v.label}`}
                  title={isPlaying ? 'Stop' : 'Play a sample'}
                  disabled={!VOICE_SAMPLES[v.id]}
                  onClick={() => (isPlaying ? stop() : play(v.id))}
                  className={cn(
                    'w-7 h-7 touch:size-11 shrink-0 inline-flex items-center justify-center rounded-md border border-line-3 bg-transparent hover:bg-raised disabled:opacity-50',
                    isPlaying ? 'text-accent' : 'text-ink-2',
                  )}
                >
                  <Icon name={isPlaying ? 'stop' : 'play'} size={14} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <span aria-hidden="true" className="text-[12px] font-semibold text-ink-2">
          Pace
        </span>
        <SegmentedControl
          label="Pace"
          variant="inset"
          value={String(value.speed)}
          onChange={(s) => onChange({ ...value, speed: Number(s) as VideoVoiceSpeed })}
          options={VIDEO_VOICE_SPEEDS.map((s) => ({ value: String(s), label: PACE_LABEL[s] }))}
          className="self-start"
        />
      </div>
    </div>
  );
}
