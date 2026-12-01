import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { detectAntigravity, inTestedAgyRange, knownAgyPaths, parseAgyModels } from '../cli.js';

const AGY = fileURLToPath(new URL('../../../../tools/agy-fixtures/', import.meta.url));

describe('Antigravity CLI detection', () => {
  it('parses the real `agy models` output (agy 1.5.20)', () => {
    const models = parseAgyModels(`Fetching available models...\n${readFileSync(join(AGY, 'fixtures', 'models.txt'), 'utf8')}`);
    expect(models).toHaveLength(10);
    expect(models[0]).toEqual({ id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' });
    expect(models.map((m) => m.id)).toContain('claude-opus-4-6-thinking');
  });

  it('skips malformed lines and duplicates', () => {
    expect(parseAgyModels('a\tA\nnot a model\n-bad\tX\na\tAgain\nb c\tB\n')).toEqual([{ id: 'a', label: 'A' }]);
  });

  it('knows where Google’s installer puts agy', () => {
    expect(knownAgyPaths({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32')).toEqual(['C:\\Users\\u\\AppData\\Local\\agy\\bin\\agy.exe']);
    expect(knownAgyPaths({ HOME: '/home/u' }, 'linux')).toEqual(['/home/u/.local/bin/agy', '/opt/homebrew/bin/agy', '/usr/local/bin/agy']);
    expect(knownAgyPaths({ LOCALAPPDATA: 'relative' }, 'win32')).toEqual([]);
  });

  it('checks the tested range', () => {
    expect(inTestedAgyRange('1.5.20')).toBe(true);
    expect(inTestedAgyRange('1.4.9')).toBe(false);
    expect(inTestedAgyRange('2.0.0')).toBe(false);
  });

  it('detects the replayed agy with its version and models, and reports a missing one', async () => {
    const info = await detectAntigravity(join(AGY, 'bin', 'agy-replay.mjs'));
    expect(info).toMatchObject({ provider: 'antigravity', found: true, version: '1.5.20', inTestedRange: true, signedIn: 'unknown' });
    expect(info.models?.length).toBe(10);
    const quick = await detectAntigravity(join(AGY, 'bin', 'agy-replay.mjs'), { models: false });
    expect(quick.models).toBeUndefined();
    expect(await detectAntigravity(join(AGY, 'nope', 'agy.exe'))).toMatchObject({ found: false, provider: 'antigravity' });
  });
});
