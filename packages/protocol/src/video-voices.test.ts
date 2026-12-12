import { describe, expect, it } from 'vitest';
import { DEFAULT_VIDEO_VOICE, VIDEO_VOICE_SAMPLE_TEXT, VIDEO_VOICE_SPEEDS, VIDEO_VOICES, VideoVoiceId, VideoVoiceSpeed } from './video-voices.js';

describe('video voices catalogue', () => {
  it('offers about ten English Kokoro voices with unique ids that match their accent and gender', () => {
    expect(VIDEO_VOICES.length).toBeGreaterThanOrEqual(8);
    expect(VIDEO_VOICES.length).toBeLessThanOrEqual(12);
    expect(new Set(VIDEO_VOICES.map((v) => v.id)).size).toBe(VIDEO_VOICES.length);
    for (const v of VIDEO_VOICES) {
      // Kokoro ids: a = American English, b = British English; f = female, m = male.
      expect(v.id).toMatch(/^[ab][fm]_[a-z]+$/);
      expect(v.id[0]).toBe(v.accent === 'American' ? 'a' : 'b');
      expect(v.id[1]).toBe(v.gender === 'female' ? 'f' : 'm');
      expect(v.label.toLowerCase()).toBe(v.id.slice(3));
    }
  });

  it('mixes both accents and both genders', () => {
    const kinds = new Set(VIDEO_VOICES.map((v) => `${v.accent} ${v.gender}`));
    expect([...kinds].sort()).toEqual(['American female', 'American male', 'British female', 'British male']);
  });

  it('validates ids and speeds, and the default is in the catalogue', () => {
    expect(VideoVoiceId.parse(DEFAULT_VIDEO_VOICE)).toBe('af_heart');
    expect(VideoVoiceId.options).toEqual(VIDEO_VOICES.map((v) => v.id));
    expect(VideoVoiceId.safeParse('af_sky').success).toBe(false);
    expect(VIDEO_VOICE_SPEEDS.map((s) => VideoVoiceSpeed.parse(s))).toEqual([0.9, 1, 1.1]);
    expect(VideoVoiceSpeed.safeParse(1.5).success).toBe(false);
  });

  it('has one short sample sentence', () => {
    expect(VIDEO_VOICE_SAMPLE_TEXT).toMatch(/^[^.!?]+[.!?]$/);
  });
});
