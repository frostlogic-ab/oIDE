import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Dialog } from '@oide/ui';

const FIELD = 'w-full box-border p-2.5 rounded-md border border-line-3 bg-ground text-ink font-mono text-[12px] resize-none outline-none focus:border-accent';

/**
 * Copy and Paste by hand, for a page without direct access to the clipboard (browsers give it to HTTPS and localhost only):
 * a box to paste into, or the text to copy, selected. The text lives in this box only, while it is open.
 */
export function ClipboardBox({ copy, onPaste, onClose }: { /** The text to copy; without it this is the box to paste into. */ copy?: string; onPaste: (text: string) => void; onClose: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const copying = copy !== undefined;

  const selectAll = () => field.current?.setSelectionRange(0, field.current.value.length);
  const copyNow = () => {
    field.current?.focus();
    selectAll();
    // The one way to copy that works without HTTPS. Where it is refused the text stays selected for the phone's own Copy.
    if (document.execCommand('copy')) onClose();
  };

  // In the body: the terminal can sit in a panel that clips or contains what is fixed.
  return createPortal(
    <Dialog
      open
      onClose={onClose}
      initialFocus={field}
      title={copying ? 'Copy from the terminal' : 'Paste into the terminal'}
      description={copying ? 'The text is selected. Press Copy, or touch and hold it.' : 'Touch and hold the box, and choose Paste.'}
      footer={
        <>
          <Button size={32} variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button size={32} variant="primary" disabled={!copying && !text} onClick={copying ? copyNow : () => onPaste(text)}>
            {copying ? 'Copy' : 'Paste'}
          </Button>
        </>
      }
    >
      <textarea
        ref={field}
        aria-label={copying ? 'Text to copy' : 'Text to paste'}
        rows={copying ? 8 : 3}
        className={FIELD}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        {...(copying ? { readOnly: true, value: copy, onFocus: selectAll } : { value: text, onChange: (e) => setText(e.target.value) })}
      />
    </Dialog>,
    document.body,
  );
}
