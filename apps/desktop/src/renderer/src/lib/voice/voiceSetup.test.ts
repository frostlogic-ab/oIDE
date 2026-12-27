import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OideBridge, VoiceSetupStatus } from '@oide/protocol';
import { installFallbackBridge } from '../bridge';
import { connectVoiceSetup, useVoiceSetup } from './voiceSetup';

/** Voice setup, the window's side: the status it shows when main's answers and events cross (web mode). */

const model = { model: 'whisper-base', label: 'Whisper base', bytes: 100, installed: false } as const;
const offer = { available: true, offer: true, stt: model, tts: { ...model, model: 'kokoro-v1' }, bytes: 200, ready: false } as VoiceSetupStatus;
const downloading: VoiceSetupStatus = { ...offer, offer: false, download: { received: 50, total: 200, part: 'stt' } };

let answer: ((s: VoiceSetupStatus) => void) | undefined;
let event: (e: { kind: 'status'; status: VoiceSetupStatus }) => void;
const invoke = vi.fn((_command: string) => new Promise<VoiceSetupStatus>((r) => (answer = r)));
installFallbackBridge({ invoke, on: (_e: string, cb: typeof event) => ((event = cb), () => undefined), platform: 'linux' } as unknown as OideBridge);

let stop: () => void;
afterEach(() => stop());

describe('voice setup: answers and events on different connections', () => {
  it("Cancel's answer that arrives after the event that ended the download does not bring the progress line back", async () => {
    stop = connectVoiceSetup();
    answer!(downloading);
    await vi.waitFor(() => expect(useVoiceSetup.getState().status).toEqual(downloading));
    const cancelled = useVoiceSetup.getState().cancel();
    event({ kind: 'status', status: offer });
    answer!(downloading);
    await cancelled;
    expect(useVoiceSetup.getState().status).toEqual(offer);
  });

  it('an answer with no event meanwhile is shown', async () => {
    stop = connectVoiceSetup();
    event({ kind: 'status', status: offer });
    const started = useVoiceSetup.getState().start();
    answer!(downloading);
    await started;
    expect(useVoiceSetup.getState().status).toEqual(downloading);
  });
});
