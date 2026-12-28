// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { AgentEvent } from '@oide/protocol';
import { useFocusHistory, useHeldHistory } from './history';

it('gives an agent nothing of the agent before it, also on its first render', () => {
  const store = useFocusHistory.getState();
  store.prepend(store.reset('before'), [{ agentId: 'before', seq: 2, ts: 1, type: 'user-text', text: 'theirs' } as AgentEvent], true);
  expect(renderHook(() => useHeldHistory('before')).result.current.events).toHaveLength(1);
  expect(renderHook(() => useHeldHistory('next')).result.current).toEqual({ events: [], hasMore: false, loading: true });
});
