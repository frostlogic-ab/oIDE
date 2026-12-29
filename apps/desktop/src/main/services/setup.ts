import { isDeepStrictEqual } from 'node:util';
import { applySetupUpdate, StoredSetupState, type Settings, type SetupState, type SetupUpdateInput } from '@oide/protocol';
import { LAST_VERSION_KEY } from './whats-new.js';

/** `ui_state` key of `SetupState`. */
export const SETUP_KEY = 'setup';

/** Someone used this profile before: it has a project, or the privacy question was shown or answered. */
export function profileUsedBefore({ projects, privacy }: { projects: number; privacy: Pick<Settings['privacy'], 'consentAnswered' | 'consentPromptsShown'> }): boolean {
  return projects > 0 || privacy.consentAnswered || privacy.consentPromptsShown > 0;
}

export interface SetupOptions {
  kv: { get(key: string): unknown; set(key: string, value: unknown): void };
  /** `profileUsedBefore` of this profile, as What's new asks it too. */
  usedBefore: () => boolean;
  /** Tells every window. */
  changed: (state: SetupState) => void;
  log: { warn(...args: unknown[]): void };
}

/**
 * First-run setup's memory (ADR 0070, docs/wiki/pages/setup.md). Make it before `WhatsNewService`, which records its
 * version at once: a profile without one, that nobody used, is new.
 */
export class SetupService {
  private state: SetupState;
  /** Setup may still open by itself in this run. */
  private mayOpen: boolean;

  constructor(private readonly o: SetupOptions) {
    const stored = this.read();
    const usedBefore = o.usedBefore();
    const origin = stored.origin ?? (o.kv.get(LAST_VERSION_KEY) === undefined && !usedBefore ? 'fresh' : 'existing');
    this.state = {
      ...stored,
      origin,
      tabShown: stored.tabShown ?? origin === 'fresh',
      // oIDE quit while setup was open.
      left: stored.left || stored.opened,
    };
    // A new profile whose first runs had no window that asked, and that somebody works with by now, is left alone.
    this.mayOpen = origin === 'fresh' && !stored.opened && !(stored.origin && usedBefore);
    o.kv.set(SETUP_KEY, this.state);
  }

  get(): SetupState {
    return this.state;
  }

  update(input: SetupUpdateInput): SetupState {
    this.set(applySetupUpdate(this.state, input));
    return this.state;
  }

  /** True once per profile: the window that gets it opens setup. */
  claimOpen(): boolean {
    if (!this.mayOpen) return false;
    this.mayOpen = false;
    this.set({ ...this.state, opened: true });
    return true;
  }

  private set(next: SetupState): void {
    if (isDeepStrictEqual(next, this.state)) return;
    this.o.kv.set(SETUP_KEY, next);
    this.state = next;
    this.o.changed(next);
  }

  private read(): StoredSetupState {
    let raw: unknown;
    try {
      raw = this.o.kv.get(SETUP_KEY);
    } catch (err) {
      this.o.log.warn('[setup] what was kept does not read; starting over', err);
    }
    const parsed = StoredSetupState.safeParse(raw ?? {});
    return parsed.success ? parsed.data : StoredSetupState.parse({});
  }
}
