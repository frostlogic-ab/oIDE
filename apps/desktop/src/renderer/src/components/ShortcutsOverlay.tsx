import { useEffect, useRef, useState } from 'react';
import { Dialog, Kbd, TextField } from '@oide/ui';
import { keymap, type Keymap } from '../lib/keymap';
import { shortcutGroups } from '../lib/shortcuts';
import { useTouch } from '../lib/phone';
import { useKeymapScope, useKeymapVersion } from '../lib/useKeymap';
import { navigate, useRouter } from '../stores/router';
import { useShortcutsOverlay } from '../stores/shortcutsOverlay';

/**
 * Keyboard shortcuts overlay: `?` anywhere outside a text field (or "Keyboard shortcuts" in the
 * command bar) lists every shortcut with the user's rebinds applied, grouped by screen with the
 * current screen first. Filter to narrow it, "Edit in Settings" opens Settings › Keyboard shortcuts.
 * By touch it first says that the keys need a keyboard, and no field takes the focus.
 * Esc or × closes. A modal keymap scope keeps keys from reaching the screen underneath.
 */
export function ShortcutsOverlay({ km = keymap }: { km?: Keymap }) {
  const open = useShortcutsOverlay((s) => s.open);
  const screen = useRouter((s) => s.route.screen);
  const touch = useTouch();
  const [filter, setFilter] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  useKeymapVersion(km);
  useKeymapScope('shortcuts-overlay', {}, { modal: true, enabled: open });
  useEffect(() => {
    if (!open) setFilter('');
  }, [open]);

  const hide = () => useShortcutsOverlay.getState().hide();
  const groups = shortcutGroups(km, screen, filter);

  return (
    <Dialog open={open} onClose={hide} title="Keyboard shortcuts" position="top" width={560} initialFocus={touch ? undefined : filterRef}>
      <div className="flex flex-col gap-3 px-5 py-4">
        {touch && (
          <p className="m-0 text-[13px] leading-[1.45] text-ink-2">
            Shortcuts need a hardware keyboard connected to this device.
          </p>
        )}
        <div className="flex items-end gap-3">
          <TextField
            ref={filterRef}
            label="Filter shortcuts"
            hideLabel
            type="search"
            size={28}
            placeholder="Filter shortcuts"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            containerClassName="flex-1 min-w-0"
            autoComplete="off"
          />
          <button
            type="button"
            className="shrink-0 h-7 touch:min-h-11 px-1 border-0 bg-transparent text-link text-[12.5px] hover:underline focus-visible:underline"
            onClick={() => {
              hide();
              navigate('settings', { section: 'keys' });
            }}
          >
            Edit in Settings
          </button>
        </div>
        {groups.length === 0 ? (
          <p role="status" className="m-0 py-4 text-[12.5px] text-ink-3">
            No shortcuts match &ldquo;{filter.trim()}&rdquo;.
          </p>
        ) : (
          groups.map((g) => (
            <section key={g.id} aria-labelledby={`shortcuts-${g.id}`} className="flex flex-col">
              <h3 id={`shortcuts-${g.id}`} className="m-0 mb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-3">
                {g.title}
              </h3>
              <ul className="m-0 p-0 list-none">
                {g.rows.map((r) => (
                  <li key={r.action} className="flex items-center gap-3 min-h-8 border-b border-line last:border-b-0 text-[12.5px] text-ink-2">
                    <span className="flex-1 min-w-0">
                      {r.label}
                      {r.custom && <span className="ml-2 text-[11px] text-ink-3">changed</span>}
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0 phone:shrink phone:max-w-[55%] phone:flex-wrap phone:justify-end phone:py-1">
                      {r.combos.map((c) => (
                        <Kbd key={c} className="text-[12px] px-2 py-0.5">
                          {c}
                        </Kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </Dialog>
  );
}
