import { describe, expect, it } from 'vitest';
import { Settings } from '@oide/protocol';
import { prDraftFor } from './agents.js';

/** `SettingsProvider.prDraft` in main: a builder is asked for a pull request draft unless its project lands with Merge into main. */
describe('prDraftFor (AgentsService settings port prDraft)', () => {
  const settings = (mode: Record<string, 'manual' | 'pull_request' | 'merge_main'>) => {
    const s = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} });
    return { ...s, agents: { ...s.agents, landing: { ...s.agents.landing, mode } } };
  };

  it('says false only for a project on Merge into main', () => {
    const s = settings({ a: 'merge_main', b: 'pull_request', c: 'manual' });
    expect(prDraftFor(s, 'a')).toBe(false);
    expect(prDraftFor(s, 'b')).toBe(true);
    expect(prDraftFor(s, 'c')).toBe(true);
    expect(prDraftFor(s, 'never-chose')).toBe(true);
  });
});
