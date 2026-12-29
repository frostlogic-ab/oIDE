/** Yes-or-no UI state by id, kept in localStorage on this computer (not a setting): which project panels are open, which setup lists are hidden. */
export function readFlags(key: string): Record<string, boolean> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'));
  } catch {
    return {};
  }
}

export function writeFlags(key: string, flags: Record<string, boolean>): void {
  try {
    localStorage.setItem(key, JSON.stringify(flags));
  } catch {
    // Storage full or unavailable: it still holds for this session.
  }
}
