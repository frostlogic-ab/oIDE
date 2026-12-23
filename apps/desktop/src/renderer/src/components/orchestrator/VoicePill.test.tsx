// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { VoicePill } from './VoicePill';
import { useVoiceIn, type VoiceInView } from '../../lib/voice/voiceIn';

const NOTICE = "USB microphone isn't connected. Listening with Headset instead.";
const show = (view: Partial<VoiceInView>) => {
  const none = () => undefined;
  render(<VoicePill view={{ ...useVoiceIn.getState(), micNotice: NOTICE, ...view }} shortcut="Ctrl Space" onDownload={none} onCancelDownload={none} onDismiss={none} onDismissError={none} />);
};

describe('VoicePill: another microphone listens', () => {
  afterEach(cleanup);

  it('says so without hiding Listening…', () => {
    show({ state: 'listening' });
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.getByText('Listening…')).toBeTruthy();
  });

  it('with the wake word, and after a short press', () => {
    show({ state: 'spotting' });
    expect(screen.getByText('Listening for “Hey oIDE”')).toBeTruthy();
    expect(screen.getByText(NOTICE)).toBeTruthy();
    cleanup();
    show({ state: 'idle' });
    expect(screen.getByRole('status', { name: 'Voice' }).textContent).toBe(NOTICE);
  });
});
