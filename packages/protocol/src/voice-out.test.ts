import { describe, expect, it } from 'vitest';
import { KOKORO_MODEL, KOKORO_SPEAKER_IDS, SayInput, firstSentences, splitSentences, voiceAccent } from './voice-out.js';
import { VIDEO_VOICES } from './video-voices.js';

describe('voice out contract (ADR 0061)', () => {
  it('has a speaker id for every catalogue voice, each distinct', () => {
    expect(Object.keys(KOKORO_SPEAKER_IDS).sort()).toEqual(VIDEO_VOICES.map((v) => v.id).sort());
    expect(new Set(Object.values(KOKORO_SPEAKER_IDS)).size).toBe(VIDEO_VOICES.length);
    expect(voiceAccent('bf_emma')).toBe('gb');
    expect(voiceAccent('am_puck')).toBe('us');
  });

  it('pins every model file by revision, size and SHA-256', () => {
    expect(KOKORO_MODEL.revision).toMatch(/^[0-9a-f]{40}$/);
    for (const f of KOKORO_MODEL.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(KOKORO_MODEL.bytes).toBe(KOKORO_MODEL.files.reduce((n, f) => n + f.bytes, 0));
  });

  it('cuts a reply to its first two sentences', () => {
    expect(firstSentences('I made the design. Its agent asks about colours! Third one? Fourth.')).toBe('I made the design. Its agent asks about colours!');
    expect(firstSentences('No full stop at the end')).toBe('No full stop at the end');
    expect(splitSentences('Use e.g. the board. Version 1.5 works.\n\n- First item\n- Second item')).toEqual(['Use e.g. the board.', 'Version 1.5 works.', '- First item', '- Second item']);
  });

  it('accepts a short say line only', () => {
    expect(SayInput.safeParse({ text: ' On it. ' }).data).toEqual({ text: 'On it.' });
    expect(SayInput.safeParse({ text: '' }).success).toBe(false);
    expect(SayInput.safeParse({ text: 'Hi', extra: 1 }).success).toBe(false);
  });
});
