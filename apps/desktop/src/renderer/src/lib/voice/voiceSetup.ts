import { create } from 'zustand';
import type { OideBridge, VoiceSetupStatus } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../bridge';
import { onWebResumed } from '../web/bridge';
import { toast } from '../../stores/ui';

/**
 * Voice setup, the window's side (wiki voice-in.md › Setting up voice): main's status of both on-device models and of
 * the one setup that downloads them (`voiceSetup.status`, `voiceSetup.event`), shown by `VoiceSetupLine` in the
 * orchestrator panel and under the switch in Settings › Orchestrator, and the Settings rows' Download and Remove.
 */

type Bridge = Pick<OideBridge, 'invoke' | 'on'>;

export interface VoiceSetupView {
  /** Null before it loads. */
  status: VoiceSetupStatus | null;
  refresh(): Promise<void>;
  /** Set up, or Retry. */
  start(): Promise<void>;
  cancel(): Promise<void>;
  dismiss(what: 'offer' | 'ready' | 'error'): Promise<void>;
  /** Settings › Orchestrator: download one model (`stt`: the speech model of `sttModel`; `tts`: the Kokoro voice). */
  download(model: 'stt' | 'tts'): Promise<void>;
  /** Settings › Orchestrator: cancel one model's download. */
  cancelDownload(model: 'stt' | 'tts'): Promise<void>;
  /** Settings › Orchestrator: delete one model to free the space. */
  remove(model: 'stt' | 'tts'): Promise<void>;
}

const bridge: Bridge = oide;

const set = (status: VoiceSetupStatus) => useVoiceSetup.setState({ status });

export const useVoiceSetup = create<VoiceSetupView>()((_set, get) => ({
  status: null,
  refresh: async () => {
    try {
      set(await bridge.invoke('voiceSetup.status', undefined));
    } catch {
      // Main without voice: no offer.
    }
  },
  start: async () => {
    try {
      set(await bridge.invoke('voiceSetup.start', undefined));
    } catch (err) {
      toast(`Could not set up voice: ${ipcErrorMessage(err)}`, 'error');
    }
  },
  cancel: async () => {
    try {
      set(await bridge.invoke('voiceSetup.cancel', undefined));
    } catch {
      // Nothing to cancel.
    }
  },
  dismiss: async (what) => {
    try {
      set(await bridge.invoke('voiceSetup.dismiss', { what }));
    } catch {
      // Main without voice.
    }
  },
  download: async (model) => {
    try {
      if (model === 'stt') await bridge.invoke('voice.downloadModel', { source: 'settings' });
      else await bridge.invoke('voiceOut.downloadModel', { source: 'settings' });
    } catch (err) {
      toast(`Could not start the download: ${ipcErrorMessage(err)}`, 'error');
    }
    await get().refresh();
  },
  cancelDownload: async (model) => {
    await bridge
      .invoke(model === 'stt' ? 'voice.cancelDownload' : 'voiceOut.cancelDownload', undefined)
      .catch(() => undefined);
    await get().refresh();
  },
  remove: async (model) => {
    try {
      await bridge.invoke(model === 'stt' ? 'voice.removeModel' : 'voiceOut.removeModel', undefined);
    } catch (err) {
      toast(ipcErrorMessage(err), 'error');
    }
    await get().refresh();
  },
}));

/** Whether this window can offer voice: what main reports (`VoiceSetupStatus.available`); yes before the status is here. */
export function useVoiceAvailable(): boolean {
  return useVoiceSetup((s) => s.status?.available ?? true);
}

/** Subscribe to main's `voiceSetup.event` and load the status. Returns the stop. */
export function connectVoiceSetup(): () => void {
  const off = bridge.on('voiceSetup.event', (e) => set(e.status));
  // Web mode: a download's progress and its end can be missed while the event stream is down.
  const offResumed = onWebResumed(() => void useVoiceSetup.getState().refresh());
  void useVoiceSetup.getState().refresh();
  return () => {
    off();
    offResumed();
  };
}
