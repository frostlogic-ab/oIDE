import { describe, expect, it } from 'vitest';
import { ORCHESTRATOR_STT_MODELS } from './orchestrator.js';
import { cleanTranscript, floatToPcm16, formatModelSize, isClearlyComplete, matchWakeWord, normalizeTranscript, pcm16ToFloat, STT_MODELS, sttModelFileUrl, VoiceAudioInput } from './voice-in.js';

describe('the speech model catalogue', () => {
  it('has every Settings › Orchestrator size, pinned to a revision, with its stated size the sum of its files', () => {
    for (const id of ORCHESTRATOR_STT_MODELS) {
      const m = STT_MODELS[id];
      expect(m.id).toBe(id);
      expect(m.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(m.bytes).toBe(m.files.reduce((n, f) => n + f.bytes, 0));
      expect(m.files.map((f) => f.role).sort()).toEqual(['decoder', 'encoder', 'tokens']);
      for (const f of m.files) {
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(sttModelFileUrl(m, f)).toBe(`https://huggingface.co/${m.repo}/resolve/${m.revision}/${f.name}`);
      }
    }
    // Smallest first, as the setting lists them.
    const sizes = ORCHESTRATOR_STT_MODELS.map((id) => STT_MODELS[id].bytes);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
    expect(formatModelSize(STT_MODELS['whisper-base'].bytes)).toBe('161 MB');
  });
});

describe('matchWakeWord', () => {
  it.each([
    ['Hey oIDE, open the board.', 'open the board.'],
    ['Hey, O.I.D.E. Create a design.', 'Create a design.'],
    ['hey oide', ''],
    ['Hey OID, start an agent', 'start an agent'],
    ['Hey, oh IDE, what is running?', 'what is running?'],
    ['Heyo ID, open the board.', 'open the board.'],
    ['Hello ID, open the board.', 'open the board.'],
    ['Um, hey oIDE, stop.', 'stop.'],
    ['Hey oIDE,show me the board', 'show me the board'],
    ['Hey oIDE.Open it', 'Open it'],
  ])('hears %j', (text, rest) => {
    expect(matchWakeWord(text)).toEqual({ matched: true, rest });
  });

  it.each(['Create a design for this brief.', "Hey, I'd like a coffee.", 'Hey there, oIDE.', 'Yesterday at lunch I told Anna hey oIDE', ''])('does not hear it in %j', (text) => {
    expect(matchWakeWord(text).matched).toBe(false);
  });
});

describe('isClearlyComplete', () => {
  it.each(['Create a design for this brief.', 'What is running right now?', 'Open the login design!'])('complete: %j', (t) => expect(isClearlyComplete(t)).toBe(true));
  it.each(['Create a design for the.', 'Open the board', 'Stop.', 'Create a design and...', 'Make it bigger and.', 'Start an agent um.'])('not yet: %j', (t) => expect(isClearlyComplete(t)).toBe(false));
});

describe('transcript helpers', () => {
  it('normalizes spelled letters and punctuation', () => {
    expect(normalizeTranscript('Hey, O.I.D.E.!')).toBe('hey oide');
  });
  it('drops Whisper noise tags', () => {
    expect(cleanTranscript('[BLANK_AUDIO]')).toBe('');
    expect(cleanTranscript(' (music) Open the board. ')).toBe('Open the board.');
  });
  it('round-trips 16-bit PCM and fits a second of it in one chunk', () => {
    const s = Float32Array.from({ length: 16_000 }, (_, i) => Math.sin(i / 10) * 0.5);
    const back = pcm16ToFloat(floatToPcm16(s));
    expect(back.length).toBe(s.length);
    for (let i = 0; i < s.length; i += 997) expect(back[i]).toBeCloseTo(s[i]!, 3);
    const pcm = Buffer.from(floatToPcm16(s)).toString('base64');
    expect(VoiceAudioInput.safeParse({ sessionId: 'v1', pcm }).success).toBe(true);
    expect(VoiceAudioInput.safeParse({ sessionId: 'v1', pcm: 'not base64!' }).success).toBe(false);
  });
});
