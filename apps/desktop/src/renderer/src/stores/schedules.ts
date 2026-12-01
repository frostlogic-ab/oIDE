import { create } from 'zustand';
import type { ScheduleSaveInput, ScheduleView } from '@oide/protocol';
import { invokeOr, oide } from '../lib/bridge';

/**
 * Schedules (ADR 0039, Schedules): saved Spawns that start at set times while oIDE is open. Main owns
 * them (keeps time, runs them, refuses Bypass and untrusted projects) and pushes `schedules.changed`;
 * every change goes through `schedules.*` (main asks the person the first time one is switched on).
 */
interface SchedulesState {
  list: ScheduleView[];
  loaded: boolean;
  apply(list: ScheduleView[]): void;
  refresh(): Promise<void>;
  save(input: ScheduleSaveInput): Promise<ScheduleView>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  runNow(id: string): Promise<string>;
}

const upsert = (list: ScheduleView[], s: ScheduleView) => (list.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s]);

export const useSchedules = create<SchedulesState>()((set, get) => ({
  list: [],
  loaded: false,
  apply: (list) => set({ list, loaded: true }),
  refresh: async () => {
    const list = await invokeOr('schedules.list', undefined, null);
    if (list) get().apply(list);
  },
  save: async (input) => {
    const s = await oide.invoke('schedules.save', input);
    set({ list: upsert(get().list, s) });
    return s;
  },
  setEnabled: async (id, enabled) => {
    const s = await oide.invoke('schedules.setEnabled', { id, enabled });
    set({ list: upsert(get().list, s) });
  },
  remove: async (id) => {
    await oide.invoke('schedules.delete', { id });
    set({ list: get().list.filter((x) => x.id !== id) });
  },
  runNow: async (id) => (await oide.invoke('schedules.runNow', { id })).agentId,
}));

export function connectSchedules(): () => void {
  return oide.on('schedules.changed', (list) => useSchedules.getState().apply(list));
}
