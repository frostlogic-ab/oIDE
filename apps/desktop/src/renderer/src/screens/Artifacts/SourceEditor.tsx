/**
 * Monaco editor for artifact sources (Markdown docs, HTML designs). Reuses the Files screen's
 * Monaco setup (local package, `oide-dark` theme, inlined editor worker), imported lazily so Monaco
 * stays out of the Artifacts chunk until an editor opens. Ctrl/Cmd+S saves.
 *
 * `value` is controlled loosely: typing reports through `onChange`; a `value` that differs from the
 * model (another version loaded) replaces the model content. A `value` the editor itself reported is
 * only an echo of typing and never goes back into the model, even when it is behind it: Monaco types
 * through EditContext `textupdate` events, which React renders at default priority, so a key can land
 * between a render and its sync, and writing that render's `value` back dropped the key (and every
 * key after it moved the cursor). That was the macOS E2E losing "with **jitter**." mid-typing.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Spinner, cn } from '@oide/ui';
import { useTouch } from '../../lib/phone';
import type { SourceLanguage } from './model';
import { PHONE_EDGES } from './phoneClasses';

/**
 * Keys typed into an embedded editor stay there. Monaco types through an EditContext element (and
 * Excalidraw through its canvas), which the app keymap does not see as an editable target, so plain
 * keys (J, K, N, Esc) would otherwise also run app shortcuts. Chorded keys (Ctrl+K) still reach it.
 */
export function keepKeysInEditor(e: KeyboardEvent): void {
  if (!e.ctrlKey && !e.metaKey && !e.altKey) e.stopPropagation();
}

type MonacoModule = typeof import('../Files/monaco/setup');
type Editor = import('../Files/monaco/setup').monaco.editor.IStandaloneCodeEditor;

export interface SourceEditorProps {
  value: string;
  language: SourceLanguage;
  /** Accessible name of the editor ("Source of Webhook retry design"). */
  label: string;
  onChange: (value: string) => void;
  onSave: () => void;
  readOnly?: boolean;
  /**
   * Put the cursor there, in view, and focus the editor (Design panel › Show in Code): a 1-based line
   * and column, or a text offset. A new object each time asks again.
   */
  reveal?: { line: number; column: number } | { offset: number } | null;
}

export default function SourceEditor({
  value,
  language,
  label,
  onChange,
  onSave,
  readOnly,
  reveal,
}: SourceEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const touch = useTouch();
  const cb = useRef({ onChange, onSave, value, touch });
  cb.current = { onChange, onSave, value, touch };
  /** `textSize` of the Monaco setup, once that is loaded. */
  const textSizeRef = useRef<MonacoModule['textSize'] | null>(null);
  /** Texts reported through `onChange` that no `value` has caught up with yet, oldest first. */
  const reported = useRef<string[]>([]);
  /** True while the model takes a `value` from the parent: that change is not typing to report as such. */
  const syncing = useRef(false);

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    (import('../Files/monaco/setup') as Promise<MonacoModule>)
      .then(({ monaco, BASE_OPTIONS, textSize }) => {
        if (disposed || !host.current) return;
        const model = monaco.editor.createModel(cb.current.value, language);
        const editor = monaco.editor.create(host.current, {
          ...BASE_OPTIONS,
          ...textSize(cb.current.touch),
          model,
          ariaLabel: label,
          readOnly: Boolean(readOnly),
          wordWrap: language === 'markdown' ? 'on' : 'off',
          lineNumbersMinChars: 3,
        });
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => cb.current.onSave());
        const sub = model.onDidChangeContent(() => {
          const text = model.getValue();
          if (syncing.current) return cb.current.onChange(text);
          // Bounded: a parent that never passes the text back (read-only use) must not grow it.
          if (reported.current.push(text) > 200) reported.current.shift();
          cb.current.onChange(text);
        });
        editorRef.current = editor;
        textSizeRef.current = textSize;
        setState('ready');
        cleanup = () => {
          sub.dispose();
          editor.dispose();
          model.dispose();
          editorRef.current = null;
        };
      })
      .catch((err) => {
        console.warn('[artifacts] editor failed to load', err);
        if (!disposed) setState('error');
      });
    return () => {
      disposed = true;
      cleanup();
    };
    // The editor is created once per language; label and readOnly are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  useEffect(() => {
    editorRef.current?.updateOptions({ ariaLabel: label, readOnly: Boolean(readOnly) });
  }, [label, readOnly]);

  // A trackpad came or went.
  useEffect(() => {
    if (textSizeRef.current) editorRef.current?.updateOptions(textSizeRef.current(touch));
  }, [touch]);

  // A layout effect, so the sync runs in the same task as the commit and no key can land in between.
  useLayoutEffect(() => {
    const model = editorRef.current?.getModel();
    if (!model) return;
    const echo = reported.current.lastIndexOf(value);
    if (echo >= 0) {
      // Typing the editor already shows; later reports are still on their way.
      reported.current.splice(0, echo + 1);
      return;
    }
    reported.current = [];
    if (model.getValue() === value) return;
    syncing.current = true;
    try {
      model.setValue(value);
    } finally {
      syncing.current = false;
    }
  }, [value, state]);

  // Show in Code: once the editor is ready and has the text.
  useEffect(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!reveal || !editor || !model) return;
    const at = 'offset' in reveal ? model.getPositionAt(reveal.offset) : { lineNumber: Math.min(reveal.line, model.getLineCount()), column: reveal.column };
    editor.setPosition(at);
    editor.revealPositionInCenter(at);
    editor.focus();
  }, [reveal, state]);

  return (
    <div
      className={cn('relative flex-1 min-w-0 min-h-0 rounded-lg border border-line-3 bg-ground overflow-hidden', PHONE_EDGES)}
      onKeyDown={keepKeysInEditor}
    >
      {state === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Spinner label="Loading the editor" />
        </div>
      )}
      {state === 'error' && <div className="p-4 text-[12.5px] text-bad">The editor could not load.</div>}
      <div ref={host} className="absolute inset-0" data-testid="artifact-source-editor" />
    </div>
  );
}
