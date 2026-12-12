// @vitest-environment jsdom
/** Export video…'s voice picker: every catalogue voice as a radio group, one sample at a time, and the Pace. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { DEFAULT_VIDEO_VOICE, VIDEO_VOICES, type VideoExportVoice } from '@oide/protocol';
import { VOICE_SAMPLES, VoicePicker } from './VoicePicker';

/** A mocked <audio>: what was played and paused. */
class FakeAudio {
  static made: FakeAudio[] = [];
  paused = true;
  currentTime = 0;
  listeners = new Map<string, () => void>();
  constructor(public src: string) {
    FakeAudio.made.push(this);
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  addEventListener(event: string, fn: () => void) {
    this.listeners.set(event, fn);
  }
}

beforeEach(() => {
  FakeAudio.made = [];
  vi.stubGlobal('Audio', FakeAudio);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Picker({ initial = { id: DEFAULT_VIDEO_VOICE, speed: 1 }, onChange = () => {} }: { initial?: VideoExportVoice; onChange?: (v: VideoExportVoice) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <VoicePicker
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
    />
  );
}

const playing = () => FakeAudio.made.filter((a) => !a.paused);

describe('VoicePicker', () => {
  it('bundles a sample for every voice', () => {
    for (const v of VIDEO_VOICES) expect(VOICE_SAMPLES[v.id], v.id).toMatch(new RegExp(`${v.id}\\.ogg`));
  });

  it('lists every voice with its accent and gender, the default selected', () => {
    render(<Picker />);
    const group = screen.getByRole('radiogroup', { name: 'Voice' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('value'))).toEqual(VIDEO_VOICES.map((v) => v.id));
    for (const v of VIDEO_VOICES) {
      expect(within(group).getByRole('radio', { name: `${v.label} ${v.accent} · ${v.gender}` })).toBeTruthy();
      expect(within(group).getByRole('button', { name: `Play a sample of ${v.label}` })).toBeTruthy();
    }
    expect((within(group).getByRole('radio', { name: /^Heart/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('plays one sample at a time: Stop or another Play stops it', () => {
    render(<Picker />);
    fireEvent.click(screen.getByRole('button', { name: 'Play a sample of Heart' }));
    expect(FakeAudio.made).toHaveLength(1);
    expect(FakeAudio.made[0]!.src).toBe(VOICE_SAMPLES.af_heart);
    expect(playing()).toHaveLength(1);
    // Play on another voice stops the first.
    fireEvent.click(screen.getByRole('button', { name: 'Play a sample of George' }));
    expect(FakeAudio.made[0]!.paused).toBe(true);
    expect(playing().map((a) => a.src)).toEqual([VOICE_SAMPLES.bm_george]);
    expect(screen.getByRole('button', { name: 'Play a sample of Heart' })).toBeTruthy();
    // Stop stops it.
    fireEvent.click(screen.getByRole('button', { name: 'Stop the sample of George' }));
    expect(playing()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Play a sample of George' })).toBeTruthy();
    // A sample that ends goes back to Play.
    fireEvent.click(screen.getByRole('button', { name: 'Play a sample of Emma' }));
    const emma = FakeAudio.made.at(-1)!;
    emma.paused = true;
    act(() => emma.listeners.get('ended')!());
    expect(screen.queryByRole('button', { name: 'Stop the sample of Emma' })).toBeNull();
  });

  it('stops the sample when it goes away (the dialog closed)', () => {
    const { unmount } = render(<Picker />);
    fireEvent.click(screen.getByRole('button', { name: 'Play a sample of Bella' }));
    expect(playing()).toHaveLength(1);
    unmount();
    expect(playing()).toEqual([]);
  });

  it('selects a voice by click and with the arrow keys, and sets the pace', () => {
    const onChange = vi.fn();
    render(<Picker onChange={onChange} />);
    fireEvent.click(screen.getByRole('radio', { name: /^Michael/ }));
    expect(onChange).toHaveBeenLastCalledWith({ id: 'am_michael', speed: 1 });
    const michael = screen.getByRole('radio', { name: /^Michael/ });
    expect(michael.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(michael, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith({ id: 'am_fenrir', speed: 1 });
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: /^Fenrir/ }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith({ id: 'af_nicole', speed: 1 });
    // Wraps around at the ends.
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith({ id: VIDEO_VOICES.at(-1)!.id, speed: 1 });

    const pace = screen.getByRole('radiogroup', { name: 'Pace' });
    expect(within(pace).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Slower', 'Normal', 'Faster']);
    expect(within(pace).getByRole('radio', { name: 'Normal' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(pace).getByRole('radio', { name: 'Faster' }));
    expect(onChange).toHaveBeenLastCalledWith({ id: VIDEO_VOICES.at(-1)!.id, speed: 1.1 });
    fireEvent.click(within(pace).getByRole('radio', { name: 'Slower' }));
    expect(onChange).toHaveBeenLastCalledWith({ id: VIDEO_VOICES.at(-1)!.id, speed: 0.9 });
  });
});
