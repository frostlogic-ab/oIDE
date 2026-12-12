/**
 * Export video…'s last voice and pace (ExportVideoDialog, VoicePicker): a preference on this computer, kept in
 * localStorage like the Preview's size (`previewSizeStore.ts`), so the next export starts on them. The voice-over
 * switch itself is not remembered: a video has no voice until the user turns it on.
 */
import { DEFAULT_VIDEO_VOICE, VideoExportVoice, type VideoExportVoice as Voice } from '@oide/protocol';

export const VIDEO_VOICE_KEY = 'oide.design.videoVoice';

export const DEFAULT_VOICE_PREF: Voice = { id: DEFAULT_VIDEO_VOICE, speed: 1 };

/** The last voice and pace chosen, or the default voice at normal pace (also for anything unreadable). */
export function readVoicePref(): Voice {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(VIDEO_VOICE_KEY) : null;
    const parsed = VideoExportVoice.safeParse(raw ? JSON.parse(raw) : null);
    return parsed.success ? parsed.data : DEFAULT_VOICE_PREF;
  } catch {
    return DEFAULT_VOICE_PREF;
  }
}

export function saveVoicePref(voice: Voice): void {
  try {
    localStorage.setItem(VIDEO_VOICE_KEY, JSON.stringify(voice));
  } catch {
    // Storage full or unavailable: the choice still holds for this dialog.
  }
}
