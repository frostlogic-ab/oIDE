import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { badFiles, reportProblem } from '../run.mjs';

describe('voice check: the report must prove that the voice spoke', () => {
  it('accepts only a run where the spec passed', () => {
    expect(reportProblem({ stats: { expected: 1, skipped: 0, unexpected: 0, flaky: 0 } })).toBeUndefined();
    expect(reportProblem({ stats: { expected: 0, skipped: 1, unexpected: 0, flaky: 0 } })).toMatch(/was skipped/);
    expect(reportProblem({ stats: { expected: 1, skipped: 1, unexpected: 0, flaky: 0 } })).toMatch(/was skipped/);
    expect(reportProblem({ stats: { expected: 0, skipped: 0, unexpected: 1, flaky: 0 } })).toMatch(/failed/);
    expect(reportProblem({ stats: { expected: 0, skipped: 0, unexpected: 0, flaky: 1 } })).toMatch(/failed/);
    expect(reportProblem({ stats: { expected: 0, skipped: 0, unexpected: 0, flaky: 0 } })).toMatch(/ran no test/);
    expect(reportProblem({})).toMatch(/ran no test/);
  });
});

describe('voice check: model files', () => {
  it('names files that are missing, or the right size with other contents', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oide-voice-check-test-'));
    try {
      const pin = (name: string, text: string) => ({ name, bytes: text.length, sha256: createHash('sha256').update(text).digest('hex') });
      writeFileSync(join(dir, 'good.txt'), 'kokoro');
      writeFileSync(join(dir, 'changed.txt'), 'kokorO');
      expect(await badFiles(dir, [pin('good.txt', 'kokoro'), pin('changed.txt', 'kokoro'), pin('missing.txt', 'kokoro')])).toEqual(['changed.txt', 'missing.txt']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
