import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STT_LANGUAGE_CODES, sttMaxTokensPerSecond, VOICE_SAMPLE_RATE, type SttLanguage } from '@oide/protocol';
import { loadWhisper } from './sherpa.js';
import { readWav } from './wav.js';

/**
 * Does the engine cut real speech short in this language (wiki voice-in.md › Checking a language)? It writes at most 6
 * tokens per second of audio unless told otherwise, and some languages need more. Recordings are of people: they stay
 * outside the repository, and nothing here downloads or writes anything. Run it with `--reporter=default`: the one
 * Vitest picks when an agent runs it hides the printout.
 */

/** The limit each recording is decoded with a second time. */
const RAISED_LIMIT = 20;

type Verdict = 'same' | 'cut short' | 'different';

/**
 * What the default limit did to a transcript. The engine picks the same tokens at either limit, so text that was cut
 * short is exactly the start of the text at the raised limit; anything else is another transcript, not a cut one. A
 * character cut in the middle of its bytes (U+FFFD at the end) is not text.
 */
function compare(atDefault: string, raised: string): Verdict {
  const clean = (t: string) => t.normalize('NFC').replace(/\uFFFD+\s*$/, '').replace(/\s+/g, ' ').trim();
  const [a, b] = [clean(atDefault), clean(raised)];
  return a === b ? 'same' : b.startsWith(a) ? 'cut short' : 'different';
}

interface Result {
  language: SttLanguage;
  name: string;
  expected: string;
  atDefault: string;
  raised: string;
}

function recordingLine(r: Result): string {
  const cut = compare(r.atDefault, r.raised) === 'cut short' ? 'yes' : 'no';
  return `${r.language}/${r.name} | expected: ${r.expected} | default: ${r.atDefault} | at ${RAISED_LIMIT}: ${r.raised} | cut short: ${cut}`;
}

/** One line per language: how many of its recordings were cut short, and the limit it has in `STT_LANGUAGES` now. */
function summaryLines(results: Result[], model: string): string[] {
  return [...new Set(results.map((r) => r.language))].map((language) => {
    const verdicts = results.filter((r) => r.language === language).map((r) => compare(r.atDefault, r.raised));
    const count = (v: Verdict) => verdicts.filter((x) => x === v).length;
    const limit = sttMaxTokensPerSecond(language) ?? 'none';
    return `${language}: ${count('cut short')} of ${verdicts.length} cut short, ${count('different')} different text (whisper-${model}; limit set now: ${limit})`;
  });
}

describe('was the transcript cut short at the default limit', () => {
  it('cut: the raised limit goes on where the default stops', () => {
    expect(compare('Współkaj drzwi i pokaż mi', 'Współkaj drzwi i pokaż mi, co się dzieje.')).toBe('cut short');
    // Stopped inside a word, and right after a finished sentence.
    expect(compare('Öppna tav', 'Öppna tavlan.')).toBe('cut short');
    expect(compare('Open the board.', 'Open the board. Then stop.')).toBe('cut short');
    // Stopped inside a character, and before the first one was complete.
    expect(compare('เปิดกระ\uFFFD', 'เปิดกระดาน')).toBe('cut short');
    expect(compare('', 'Open the board.')).toBe('cut short');
  });

  it('not cut: the same text, whatever the spacing or the form of its accents', () => {
    expect(compare('Open the board.', 'Open the board.')).toBe('same');
    expect(compare(' O\u0308ppna  tavlan. ', 'Öppna tavlan.')).toBe('same');
    expect(compare('', '')).toBe('same');
  });

  it('simply different text is not cut, also when it is shorter or shares its first words', () => {
    expect(compare('Open the door.', 'Open the board and show me.')).toBe('different');
    expect(compare('Open the board.', 'Open the board now.')).toBe('different');
    expect(compare('Open the board and stop.', 'Open the board')).toBe('different');
    expect(compare('Open the board.', '')).toBe('different');
  });

  it('prints both texts per recording and counts per language', () => {
    const cut: Result = { language: 'pl', name: 'a', expected: 'Raz dwa trzy.', atDefault: 'Raz dwa', raised: 'Raz dwa trzy.' };
    const other: Result = { language: 'pl', name: 'b', expected: 'Raz.', atDefault: 'Ras.', raised: 'Raz.' };
    const same: Result = { language: 'sv', name: 'c', expected: 'Hej.', atDefault: 'Hej.', raised: 'Hej.' };
    expect(recordingLine(cut)).toBe('pl/a | expected: Raz dwa trzy. | default: Raz dwa | at 20: Raz dwa trzy. | cut short: yes');
    expect(recordingLine(other)).toMatch(/cut short: no$/);
    const [pl, sv, ...rest] = summaryLines([cut, other, same], 'base');
    expect(pl).toMatch(/^pl: 1 of 2 cut short, 1 different text \(whisper-base;/);
    expect(sv).toMatch(/^sv: 0 of 1 cut short, 0 different text \(whisper-base;/);
    expect(rest).toEqual([]);
  });
});

/** `<language code>/<name>.wav`, each with its spoken words in `<name>.txt`. A folder this cannot use is an error. */
function recordings(dir: string): { language: SttLanguage; name: string; expected: string; samples: Float32Array }[] {
  const folders = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
  return folders.flatMap(({ name: folder }) => {
    const language = STT_LANGUAGE_CODES.find((c) => c === folder);
    if (!language) throw new Error(`"${folder}" is not the code of an offered language (packages/protocol/src/stt-languages.ts)`);
    const names = readdirSync(join(dir, folder)).filter((f) => f.endsWith('.wav')).map((f) => f.slice(0, -'.wav'.length));
    return names.map((name) => {
      const { sampleRate, samples } = readWav(readFileSync(join(dir, folder, `${name}.wav`)));
      if (sampleRate !== VOICE_SAMPLE_RATE) throw new Error(`${folder}/${name}.wav is ${sampleRate} Hz; it must be ${VOICE_SAMPLE_RATE} Hz mono`);
      const expected = readFileSync(join(dir, folder, `${name}.txt`), 'utf8').replace(/\s+/g, ' ').trim();
      return { language, name, expected, samples };
    });
  });
}

const modelDir = process.env.OIDE_STT_MODEL_DIR;
const recordingsDir = process.env.OIDE_STT_RECORDINGS_DIR;

describe.skipIf(!modelDir || !recordingsDir)('spoken languages with the on-device Whisper model', () => {
  it('decodes every recording at the default limit and at the raised one', async () => {
    const size = ['tiny', 'base', 'small'].find((s) => existsSync(join(modelDir!, `${s}-encoder.int8.onnx`)));
    if (!size) throw new Error('OIDE_STT_MODEL_DIR holds no Whisper model');
    const file = (name: string) => join(modelDir!, `${size}-${name}`);
    const all = recordings(recordingsDir!);
    expect(all.length, 'recordings in OIDE_STT_RECORDINGS_DIR').toBeGreaterThan(0);
    const whisper = await loadWhisper({ encoder: file('encoder.int8.onnx'), decoder: file('decoder.int8.onnx'), tokens: file('tokens.txt') }, 4);
    const results: Result[] = [];
    for (const { language, name, expected, samples } of all) {
      const atDefault = await whisper.transcribe(samples, language);
      const raised = await whisper.transcribe(samples, language, RAISED_LIMIT);
      results.push({ language, name, expected, atDefault, raised });
    }
    // The answer is this printout: a person reads it and decides whether a language gets a limit.
    console.log([...results.map(recordingLine), '', ...summaryLines(results, size)].join('\n'));
  }, 3_600_000);
});
