// @vitest-environment jsdom
/** Export video…: the goal, length, format and voice-over, and the options Make video hands on. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { Project, VIDEO_EXPORT_LIMITS, type VideoExportOptions } from '@oide/protocol';
import { useProjects } from '../../stores/projects';
import { ExportVideoDialog, VIDEO_GOAL_PLACEHOLDER, VIDEO_NOTE, VIDEO_NO_PROJECT, VIDEO_PROJECT_HINT, VOICE_HINT } from './ExportVideoDialog';
import { VIDEO_VOICE_KEY } from './videoVoicePrefs';

class FakeAudio {
  static made: FakeAudio[] = [];
  paused = true;
  currentTime = 0;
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
  addEventListener() {}
}

beforeEach(() => {
  FakeAudio.made = [];
  vi.stubGlobal('Audio', FakeAudio);
  localStorage.removeItem(VIDEO_VOICE_KEY);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The dialog with an opener, as the Viewer has it. */
function Harness({ onSubmit, page, askProject }: { onSubmit: (o: VideoExportOptions, projectId?: string) => void; page?: { path: string; label: string }; askProject?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Reopen
      </button>
      <ExportVideoDialog open={open} onClose={() => setOpen(false)} title="Docs site" {...(page ? { page } : {})} askProject={askProject ?? false} onSubmit={onSubmit} />
    </>
  );
}

const dialog = () => screen.getByRole('dialog', { name: 'Export video' });
const make = () => within(dialog()).getByRole('button', { name: 'Make video' }) as HTMLButtonElement;

describe('ExportVideoDialog', () => {
  it('needs a goal; the defaults are 30 s, 16:9 and no voice', () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    const goal = within(dialog()).getByLabelText('Goal') as HTMLTextAreaElement;
    expect(goal.placeholder).toBe(VIDEO_GOAL_PLACEHOLDER);
    expect(goal.maxLength).toBe(VIDEO_EXPORT_LIMITS.goal);
    expect(dialog().textContent).toContain(`0 / ${VIDEO_EXPORT_LIMITS.goal}`);
    expect(dialog().textContent).toContain(VIDEO_NOTE);
    expect(make().disabled).toBe(true);
    fireEvent.change(goal, { target: { value: '   ' } });
    expect(make().disabled).toBe(true);
    fireEvent.change(goal, { target: { value: ' Show the pricing page ' } });
    expect(dialog().textContent).toContain(`23 / ${VIDEO_EXPORT_LIMITS.goal}`);
    expect(make().disabled).toBe(false);

    const length = within(dialog()).getByRole('radiogroup', { name: 'Length' });
    expect(within(length).getAllByRole('radio').map((r) => r.textContent)).toEqual(['15 s', '30 s', '60 s', '90 s']);
    expect(within(length).getByRole('radio', { name: '30 s' }).getAttribute('aria-checked')).toBe('true');
    const format = within(dialog()).getByRole('radiogroup', { name: 'Format' });
    expect(within(format).getAllByRole('radio').map((r) => r.textContent)).toEqual(['16:9 landscape', '9:16 vertical', '1:1 square']);
    const voiceOver = within(dialog()).getByRole('switch', { name: 'Voice-over' });
    expect(voiceOver.getAttribute('aria-checked')).toBe('false');
    expect(within(dialog()).queryByRole('radiogroup', { name: 'Voice' })).toBeNull();

    fireEvent.click(make());
    expect(onSubmit).toHaveBeenCalledWith({ goal: 'Show the pricing page', durationSec: 30, voice: null, aspect: '16:9' });
  });

  it('sends the chosen length, format, voice, pace and page', () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} page={{ path: 'variants/bold/index.html', label: 'bold' }} />);
    expect(dialog().textContent).toContain('A short product video of Docs site (bold).');
    fireEvent.change(within(dialog()).getByLabelText('Goal'), { target: { value: 'Give a rundown' } });
    fireEvent.click(within(dialog()).getByRole('radio', { name: '90 s' }));
    fireEvent.click(within(dialog()).getByRole('radio', { name: '9:16 vertical' }));
    fireEvent.click(within(dialog()).getByRole('switch', { name: 'Voice-over' }));
    expect(dialog().textContent).toContain(VOICE_HINT);
    // The default voice at normal pace, then another voice and a faster pace.
    expect((within(dialog()).getByRole('radio', { name: /^Heart/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dialog()).getByRole('radio', { name: /^Emma/ }));
    fireEvent.click(within(dialog()).getByRole('radio', { name: 'Faster' }));
    fireEvent.click(make());
    expect(onSubmit).toHaveBeenCalledWith({ goal: 'Give a rundown', durationSec: 90, voice: { id: 'bf_emma', speed: 1.1 }, aspect: '9:16', page: 'variants/bold/index.html' });
  });

  it('remembers the voice and pace for the next export, and stops a sample when it closes', () => {
    render(<Harness onSubmit={() => {}} />);
    fireEvent.click(within(dialog()).getByRole('switch', { name: 'Voice-over' }));
    fireEvent.click(within(dialog()).getByRole('radio', { name: /^George/ }));
    fireEvent.click(within(dialog()).getByRole('radio', { name: 'Slower' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Play a sample of George' }));
    expect(FakeAudio.made.filter((a) => !a.paused)).toHaveLength(1);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(FakeAudio.made.filter((a) => !a.paused)).toEqual([]);

    // Reopened: a fresh form (no goal, voice-over off), with George at the slower pace when it is turned on.
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    expect((within(dialog()).getByLabelText('Goal') as HTMLTextAreaElement).value).toBe('');
    fireEvent.click(within(dialog()).getByRole('switch', { name: 'Voice-over' }));
    expect((within(dialog()).getByRole('radio', { name: /^George/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(dialog()).getByRole('radio', { name: 'Slower' }).getAttribute('aria-checked')).toBe('true');
  });

  it('closes with Esc, stopping a sample', () => {
    render(<Harness onSubmit={() => {}} />);
    fireEvent.click(within(dialog()).getByRole('switch', { name: 'Voice-over' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Play a sample of Puck' }));
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(FakeAudio.made.every((a) => a.paused)).toBe(true);
  });

  it('ignores a remembered voice it does not know', () => {
    localStorage.setItem(VIDEO_VOICE_KEY, JSON.stringify({ id: 'xx_gone', speed: 3 }));
    render(<Harness onSubmit={() => {}} />);
    fireEvent.click(within(dialog()).getByRole('switch', { name: 'Voice-over' }));
    expect((within(dialog()).getByRole('radio', { name: /^Heart/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(dialog()).getByRole('radio', { name: 'Normal' }).getAttribute('aria-checked')).toBe('true');
  });

  it('asks which project the agent runs under once main needs one (a Personal design), and sends it', () => {
    const project = (id: string, name: string) => Project.parse({ id, name, path: `/code/${id}`, trusted: true, createdAt: 1 });
    useProjects.setState({ list: [project('p1', 'Shop'), project('p2', 'Docs')], loaded: true });
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} askProject />);
    const pick = within(dialog()).getByLabelText('Run the agent under') as HTMLSelectElement;
    expect(pick.value).toBe('p1');
    expect(within(dialog()).getByText(VIDEO_PROJECT_HINT)).toBeTruthy();
    fireEvent.change(pick, { target: { value: 'p2' } });
    fireEvent.change(within(dialog()).getByLabelText('Goal'), { target: { value: 'Show the docs' } });
    fireEvent.click(make());
    expect(onSubmit).toHaveBeenCalledWith({ goal: 'Show the docs', durationSec: 30, voice: null, aspect: '16:9' }, 'p2');
  });

  it('with no project open, says to add one and keeps Make video off', () => {
    useProjects.setState({ list: [], loaded: true });
    render(<Harness onSubmit={() => {}} askProject />);
    fireEvent.change(within(dialog()).getByLabelText('Goal'), { target: { value: 'Show the docs' } });
    expect(within(dialog()).getByRole('alert').textContent).toBe(VIDEO_NO_PROJECT);
    expect(make().disabled).toBe(true);
  });
});
