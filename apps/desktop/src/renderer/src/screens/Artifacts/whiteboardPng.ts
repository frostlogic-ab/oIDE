/**
 * A whiteboard rendered as a PNG image attachment, for Turn into a design… (Viewer.tsx). A lazy chunk:
 * it loads Excalidraw, so the Viewer imports it only when the item is chosen. Exported as Sketch exports
 * (components/SketchDialog.tsx): `exportToBlob` on the whiteboard's own background (white by default),
 * light theme, at most `SKETCH_MAX_SIDE` px and within `ATTACHMENT_LIMITS.imageBytes` (lib/sketch.ts).
 */
import './excalidraw-env';
import { exportToBlob, restoreElements } from '@excalidraw/excalidraw';
import type { BinaryFiles } from '@excalidraw/excalidraw/types';
import type { ImageAttachment } from '@oide/protocol';
import { blobBase64 } from '../../lib/attachments';
import { exportFittingSketch, SKETCH_PADDING } from '../../lib/sketch';

type Elements = Parameters<typeof restoreElements>[0];

/** Throws (with a message for the user) when the scene cannot be read or has nothing drawn on it. */
export async function whiteboardPng(json: string): Promise<ImageAttachment> {
  let raw: { elements?: unknown; appState?: { viewBackgroundColor?: unknown }; files?: unknown };
  try {
    raw = JSON.parse(json) as typeof raw;
  } catch {
    throw new Error("The whiteboard can't be read as an Excalidraw scene.");
  }
  const elements = (Array.isArray(raw.elements) ? restoreElements(raw.elements as Elements, null, { refreshDimensions: true, repairBindings: true }) : []).filter((e) => !e.isDeleted);
  if (!elements.length) throw new Error('The whiteboard is empty: draw the layout first.');
  const files = (raw.files && typeof raw.files === 'object' ? raw.files : {}) as BinaryFiles;
  const background = typeof raw.appState?.viewBackgroundColor === 'string' ? raw.appState.viewBackgroundColor : '#ffffff';
  const blob = await exportFittingSketch((getDimensions) =>
    exportToBlob({
      elements,
      files,
      mimeType: 'image/png',
      exportPadding: SKETCH_PADDING,
      getDimensions,
      appState: { exportBackground: true, viewBackgroundColor: background, exportWithDarkMode: false, exportEmbedScene: false },
    }),
  );
  return { kind: 'image', mediaType: 'image/png', dataBase64: await blobBase64(blob), name: 'whiteboard.png' };
}
