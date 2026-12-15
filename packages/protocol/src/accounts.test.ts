import { describe, expect, it } from 'vitest';
import { AccountsSettings, newAgentAccountId, spawnDefaultAccount } from './accounts.js';

const accounts = (spawnDefault?: string, list = ['acc-work01', 'acc-home01']): AccountsSettings =>
  AccountsSettings.parse({ list: list.map((id) => ({ id, label: id })), ...(spawnDefault ? { spawnDefault } : {}) });

describe('newAgentAccountId (what an artifact, plan, video or retrieval agent starts on)', () => {
  it('is "Default for new agents" when it is an extra account that still exists', () => {
    expect(newAgentAccountId(accounts('acc-work01'), 'claude', 'sonnet')).toBe('acc-work01');
    expect(newAgentAccountId(accounts('acc-home01'), 'claude', 'claude-opus-5-5')).toBe('acc-home01');
  });

  it('is none once that account was removed from the list, as Spawn falls back to the default account', () => {
    const s = accounts('acc-gone01');
    expect(spawnDefaultAccount(s)).toBe('default');
    expect(newAgentAccountId(s, 'claude', 'sonnet')).toBeUndefined();
  });

  it('is none for the default account, set or unset', () => {
    expect(newAgentAccountId(accounts('default'), 'claude', 'sonnet')).toBeUndefined();
    expect(newAgentAccountId(accounts(), 'claude', 'sonnet')).toBeUndefined();
  });

  it('is none for Codex and Antigravity', () => {
    expect(newAgentAccountId(accounts('acc-work01'), 'codex', 'gpt-5.5')).toBeUndefined();
    expect(newAgentAccountId(accounts('acc-work01'), 'antigravity', 'default')).toBeUndefined();
  });

  it('is none for a "Your models" lead: it has no Claude plan', () => {
    expect(newAgentAccountId(accounts('acc-work01'), 'claude', 'custom:local1')).toBeUndefined();
  });
});
