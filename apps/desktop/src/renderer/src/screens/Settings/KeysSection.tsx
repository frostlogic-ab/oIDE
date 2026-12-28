import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, Kbd } from '@oide/ui';
import { DEFAULT_BINDINGS, comboLabel, keymap, type Keymap } from '../../lib/keymap';
import { actionLabel as labelOf } from '../../lib/shortcuts';
import { useTouch } from '../../lib/phone';
import { useKeymapVersion } from '../../lib/useKeymap';
import { ComboRecorder } from './ComboRecorder';
import { H1, Rd, Row, Sec, outlineBtn } from './ui';

/**
 * Settings › Keyboard shortcuts. Change records the next key combo (Esc cancels); a combo another
 * action already uses shows a warning and saving takes it from that action. Reset goes back to the
 * built-in keys. Rebinds are saved in Settings (`keybindings`), see lib/keybindings.ts.
 */
export function KeysSection({ km = keymap }: { km?: Keymap }) {
  useKeymapVersion(km);
  const mac = km.mac;
  const touch = useTouch();
  const bindings = km.getBindings();
  const actions = Object.keys({ ...DEFAULT_BINDINGS, ...bindings });
  const [recording, setRecording] = useState<{ action: string; combo?: string } | null>(null);
  const customCount = actions.filter((a) => km.isCustom(a)).length;
  const anyCustom = customCount > 0;
  const [confirmReset, setConfirmReset] = useState(false);

  // Each action's Change button, so focus can go back to it when recording ends (Save, Cancel, Esc).
  const changeButtons = useRef(new Map<string, HTMLButtonElement>());
  const returnFocusTo = useRef<string | null>(null);
  useEffect(() => {
    if (recording) {
      returnFocusTo.current = recording.action;
      return;
    }
    const action = returnFocusTo.current;
    returnFocusTo.current = null;
    // Left by a tap on another control, that one keeps the focus.
    if (action && (document.activeElement ?? document.body) === document.body) changeButtons.current.get(action)?.focus({ preventScroll: true });
  }, [recording]);

  return (
    <>
      <H1>Keyboard shortcuts</H1>
      <Rd>
        Shortcuts work in the oIDE window only, never system-wide. Single keys are ignored while you type in a field. Choose Change, then press the new keys.
        {touch && ' That needs a hardware keyboard; Reset works without one.'}
      </Rd>
      <Sec>Shortcuts</Sec>
      {actions.map((action) => {
        const combos = bindings[action] ?? [];
        const custom = km.isCustom(action);
        const rec = recording?.action === action ? recording : null;
        const clash = rec?.combo ? km.conflicts(rec.combo, action) : [];
        const title = labelOf(action);
        return (
          <Row
            key={action}
            title={title}
            desc={custom ? `Changed · default ${km.defaultsFor(action).map((c) => comboLabel(c, mac)).join(', ') || 'none'}` : undefined}
            error={
              clash.length > 0 && rec?.combo ? (
                <>
                  {comboLabel(rec.combo, mac)} is already used for {clash.map(labelOf).join(', ')}. Saving takes it from there.
                </>
              ) : undefined
            }
          >
            {({ titleId, errorId }) =>
              rec ? (
                <ComboRecorder
                  title={title}
                  titleId={titleId}
                  {...(errorId ? { errorId } : {})}
                  combo={rec.combo}
                  mac={mac}
                  onCombo={(combo) => setRecording({ action, combo })}
                  onSave={(combo) => {
                    km.assign(action, combo);
                    setRecording(null);
                  }}
                  onCancel={() => setRecording(null)}
                  testId={`record-${action}`}
                />
              ) : (
                <span className="flex items-center gap-1.5 flex-wrap justify-end">
                  {combos.length === 0 && <span className="text-[12px] text-ink-3">Not set</span>}
                  {combos.map((c) => (
                    <Kbd key={c} className="text-[12px] px-2 py-0.5">
                      {comboLabel(c, mac)}
                    </Kbd>
                  ))}
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) changeButtons.current.set(action, el);
                      else changeButtons.current.delete(action);
                    }}
                    className={outlineBtn}
                    aria-label={`Change shortcut for ${title}`}
                    onClick={() => setRecording({ action })}
                  >
                    Change
                  </button>
                  {custom && (
                    <button type="button" className={outlineBtn} aria-label={`Reset shortcut for ${title}`} onClick={() => km.resetBinding(action)}>
                      Reset
                    </button>
                  )}
                </span>
              )
            }
          </Row>
        );
      })}
      {anyCustom && (
        <div className="mt-4">
          <button type="button" className={outlineBtn} onClick={() => setConfirmReset(true)}>
            Reset all shortcuts
          </button>
        </div>
      )}
      <Dialog
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Reset all shortcuts?"
        description={`${customCount} ${customCount === 1 ? 'shortcut goes' : 'shortcuts go'} back to oIDE's defaults.`}
        footer={
          <>
            <Button size={32} onClick={() => setConfirmReset(false)}>
              Cancel
            </Button>
            <Button
              size={32}
              variant="danger"
              onClick={() => {
                km.resetBinding();
                setConfirmReset(false);
              }}
            >
              Reset all
            </Button>
          </>
        }
      />

    </>
  );
}
