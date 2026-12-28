/**
 * Sketch (lazy chunk, opened by `SketchButton` in Attachments.tsx): draw something in an embedded
 * Excalidraw and attach it as a PNG image, like a pasted screenshot. Nothing is written to disk or the
 * store: the scene stays in memory next to the attachment (`AttachmentsState.sketches`) so Edit sketch
 * can reopen it, and goes when the attachment is removed or the message is sent.
 *
 * - Excalidraw as in WhiteboardEditor.tsx: dark theme on the oIDE tokens, bundled fonts
 *   (excalidraw-env.ts), no AI, embeds, file open/save or image export; the library trigger is hidden
 *   too (excalidraw-theme.css: a throwaway sketch has nothing to keep there).
 * - Attach sketch (Ctrl/Cmd+Enter) exports every element on white (lines read best on light for the
 *   model), at most `SKETCH_MAX_SIDE` px and within `ATTACHMENT_LIMITS.imageBytes` (lib/sketch.ts),
 *   through `exportToBlob` (canvas PNG, no WebAssembly).
 * - By touch a new sketch opens with the pen, so a finger's first stroke draws; else with the selection tool.
 * - Esc while Excalidraw has nothing to cancel (no selection, picked tool, menu or text being edited), Esc
 *   from the footer, or Cancel: closes at once when nothing was drawn (or, editing, nothing changed),
 *   else asks "Discard this sketch?". A press on the scrim never closes it.
 */
import '../screens/Artifacts/excalidraw-env';
import '@excalidraw/excalidraw/index.css';
import '../screens/Artifacts/excalidraw-theme.css';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Excalidraw, MainMenu, exportToBlob, hashElementsVersion, restoreElements } from '@excalidraw/excalidraw';
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement, NonDeleted } from '@excalidraw/excalidraw/element/types';
import type { ImageAttachment, SketchSurface } from '@oide/protocol';
import { Button, Dialog } from '@oide/ui';
import { blobBase64 } from '../lib/attachments';
import { modEnterLabel } from '../lib/bridge';
import { exportFittingSketch, nextSketchName, SKETCH_PADDING, type SketchScene } from '../lib/sketch';
import { trackSketchAttached, trackSketchDiscarded } from '../lib/telemetry';
import { keepKeysInEditor } from '../screens/Artifacts/SourceEditor';
import { usePhone, useTouch } from '../lib/phone';
import type { AttachmentsState } from './Attachments';

export interface SketchDialogProps {
  state: AttachmentsState;
  /** The sketch attachment to edit (its scene is in `state.sketches`), or `null` for a new sketch. */
  editKey: string | null;
  surface: SketchSurface;
  onClose: () => void;
}

const UI_OPTIONS = {
  canvasActions: {
    loadScene: false,
    saveToActiveFile: false,
    export: false as const,
    saveAsImage: false,
    toggleTheme: false,
    changeViewBackgroundColor: false,
    clearCanvas: true,
  },
};

type Elements = readonly ExcalidrawElement[];

const visible = (elements: Elements): Array<NonDeleted<ExcalidrawElement>> => elements.filter((e) => !e.isDeleted) as Array<NonDeleted<ExcalidrawElement>>;

/** The tool a sketch opens with. */
type StartTool = 'selection' | 'freedraw';

/**
 * Excalidraw has nothing of its own for Esc to cancel: no selection, menu, dialog or text being edited, and no tool but
 * the selection tool or the one the sketch opened with (the person did not pick that one, so Esc need not drop it first).
 */
function idle(a: AppState, startTool: StartTool): boolean {
  return (
    !a.editingTextElement &&
    !a.newElement &&
    !a.multiElement &&
    !a.editingLinearElement &&
    !a.contextMenu &&
    !a.openMenu &&
    !a.openDialog &&
    !a.openPopup &&
    (a.activeTool.type === 'selection' || a.activeTool.type === startTool) &&
    Object.keys(a.selectedElementIds).length === 0
  );
}

export default function SketchDialog({ state, editKey, surface, onClose }: SketchDialogProps) {
  const phone = usePhone();
  const touch = useTouch();
  const stored = editKey ? state.sketches[editKey] : undefined;
  const editing = Boolean(editKey && stored);
  // Read once: the dialog is mounted for one sketch.
  const [startTool] = useState<StartTool>(touch && !editing ? 'freedraw' : 'selection');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const initialData = useMemo<ExcalidrawInitialDataState>(() => sceneData(stored, startTool), []);
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const initialHash = useRef<number | null>(null);
  const [count, setCount] = useState(() => visible((initialData.elements ?? []) as Elements).length);
  const [changed, setChanged] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Nothing to lose: nothing drawn, or (editing) the scene as it was opened.
  const dirty = editing ? changed : count > 0;

  const onChange = (elements: Elements) => {
    const hash = hashElementsVersion(elements);
    if (initialHash.current === null) initialHash.current = hash;
    else if (hash !== initialHash.current) setChanged(true);
    setCount(visible(elements).length);
    setError(null);
  };

  const requestClose = () => {
    if (exporting) return;
    if (dirty) setConfirming(true);
    else onClose();
  };

  const discard = () => {
    trackSketchDiscarded(surface);
    onClose();
  };

  const attach = async () => {
    const ex = api.current;
    if (!ex || exporting) return;
    const elements = visible(ex.getSceneElements());
    if (!elements.length) return;
    const files = ex.getFiles();
    setExporting(true);
    setError(null);
    try {
      const blob = await exportFittingSketch((getDimensions) =>
        exportToBlob({
          elements,
          files,
          mimeType: 'image/png',
          exportPadding: SKETCH_PADDING,
          getDimensions,
          appState: { exportBackground: true, viewBackgroundColor: '#ffffff', exportWithDarkMode: false, exportEmbedScene: false },
        }),
      );
      const current = editKey ? state.items.find((i) => i.key === editKey)?.attachment : undefined;
      const name = current?.kind === 'image' && current.name ? current.name : nextSketchName(state.attachments);
      const image: ImageAttachment = { kind: 'image', mediaType: 'image/png', dataBase64: await blobBase64(blob), name };
      const scene: SketchScene = { elements, files: files as Record<string, unknown> };
      const refused = state.putSketch(image, scene, editing ? editKey : null);
      if (refused) {
        setError(refused);
        return;
      }
      trackSketchAttached(surface, elements.length, editing);
      onClose();
    } catch (err) {
      setError((err as Error).message || 'The sketch could not be exported.');
    } finally {
      setExporting(false);
    }
  };

  const onKeyDownCapture = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !confirming) {
      // Text being typed in the canvas: Excalidraw's own Ctrl/Cmd+Enter finishes it.
      if ((e.target as HTMLElement | null)?.tagName === 'TEXTAREA') return;
      e.preventDefault();
      e.stopPropagation();
      void attach();
    }
  };

  const onCanvasKeyDownCapture = (e: KeyboardEvent) => {
    // Esc first belongs to Excalidraw (deselect, drop the tool, close a menu, finish text); with nothing to
    // cancel there, it closes the sketch like Esc anywhere else in the dialog.
    if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
    const a = api.current?.getAppState();
    if (a && !idle(a, startTool)) return;
    e.preventDefault();
    e.stopPropagation();
    requestClose();
  };

  const empty = count === 0;
  return (
    // Its events end at SketchButton's boundary (Attachments.tsx), not at the prompt input it is portaled out of.
    <div onKeyDownCapture={onKeyDownCapture}>
      <Dialog
        open
        onClose={requestClose}
        dismissOnScrim={false}
        title={editing ? 'Edit sketch' : 'Sketch'}
        description={phone ? undefined : 'Draw boxes, arrows and a few labels. It is attached as an image.'}
        width="90vw"
        showClose
        // On a phone it covers the whole visible window, above the keyboard.
        className="h-[90vh] min-w-[640px] min-h-[480px] phone:fixed phone:inset-x-0 phone:top-(--app-top) phone:h-(--app-height) phone:rounded-none phone:border-0"
        footer={
          <div className="flex flex-1 items-center gap-2">
            <span role={error ? 'alert' : undefined} className={`flex-1 min-w-0 text-[12px] ${error ? 'text-bad' : 'text-ink-3'}`}>
              {error ?? (empty ? 'Draw something first.' : '')}
            </span>
            <Button variant="secondary" size={32} onClick={requestClose} disabled={exporting}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size={32}
              onClick={() => void attach()}
              disabled={empty}
              loading={exporting}
              kbd={phone ? undefined : modEnterLabel()}
              title={empty ? 'Draw something first.' : undefined}
              aria-keyshortcuts="Control+Enter Meta+Enter"
            >
              Attach sketch
            </Button>
          </div>
        }
      >
        <div
          className="oide-whiteboard oide-sketch relative w-full shrink-0 min-h-[320px] h-[calc(90vh-150px)] phone:min-h-0 phone:h-[calc(var(--app-height)-148px)] writing-low:min-h-[120px] rounded-[8px] overflow-hidden border border-line-3"
          onKeyDownCapture={onCanvasKeyDownCapture}
          onKeyDown={keepKeysInEditor}
        >
          <Excalidraw
            excalidrawAPI={(a) => {
              api.current = a;
            }}
            initialData={initialData}
            theme="dark"
            name="Sketch"
            onChange={onChange}
            UIOptions={UI_OPTIONS}
            aiEnabled={false}
            validateEmbeddable={() => false}
            handleKeyboardGlobally={false}
            autoFocus
            onLinkOpen={(_element, event) => event.preventDefault()}
          >
            <MainMenu>
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.DefaultItems.Help />
            </MainMenu>
          </Excalidraw>
        </div>
      </Dialog>
      {confirming && (
        <Dialog
          open
          onClose={() => setConfirming(false)}
          title={editing ? 'Discard these changes?' : 'Discard this sketch?'}
          description={editing ? 'The sketch stays attached as it was.' : 'The drawing is not attached and cannot be brought back.'}
          dismissOnScrim={false}
          footer={
            <>
              <Button variant="secondary" size={32} onClick={() => setConfirming(false)}>
                Keep drawing
              </Button>
              <Button variant="danger" size={32} onClick={discard}>
                Discard
              </Button>
            </>
          }
        />
      )}
    </div>
  );
}

/** Excalidraw's initial data: the stored scene when editing, else an empty canvas. */
function sceneData(scene: SketchScene | undefined, startTool: StartTool): ExcalidrawInitialDataState {
  const appState: ExcalidrawInitialDataState['appState'] = { theme: 'dark', activeTool: { type: startTool, customType: null, locked: false, lastActiveTool: null } };
  if (!scene) return { elements: [], appState };
  return {
    elements: restoreElements(scene.elements as ExcalidrawInitialDataState['elements'], null, { refreshDimensions: false, repairBindings: true }),
    files: scene.files as BinaryFiles,
    appState,
    scrollToContent: true,
  };
}
