import type { ReactNode, SVGProps } from 'react';
import { cn } from './cn.js';

/**
 * Stroke icons from the Mission Control canvas (viewBox 24, stroke 1.7, round caps/joins).
 * Paths are copied from docs/wiki/raw/design/*.dc.html. Names marked "extra" are not on the
 * canvas but follow the same style. Never use emoji for icons.
 */
const P = {
  /** Rail: Agents (wall). */
  agents: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  /** Rail: Artifacts; also "Attach artifact" and artifact context chips. */
  artifacts: (
    <>
      <path d="M12 3l9 5-9 5-9-5z" />
      <path d="M3 13l9 5 9-5" />
    </>
  ),
  /** Kanban board (artifact kind `board`): three columns. */
  board: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16M15 4v16" />
    </>
  ),
  /** Extra: whiteboard (artifact kind `whiteboard`): two shapes joined by a line, as on its placeholder thumbnail. */
  whiteboard: (
    <>
      <rect x="2.5" y="4" width="8" height="8" rx="1.5" />
      <circle cx="17" cy="16" r="4.5" />
      <path d="M6.5 12v2.5a1.5 1.5 0 0 0 1.5 1.5h4.5" />
    </>
  ),
  /** Rail: Files; also file rows and file context chips. */
  file: (
    <>
      <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" />
      <path d="M14 3v5h5" />
    </>
  ),
  /** Rail: Source control. */
  'source-control': (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="8" r="2" />
      <path d="M6 7v10" />
      <path d="M18 10c0 4-6 3-12 7" />
    </>
  ),
  /** Rail: Vault (extra); also an SSH key in it. */
  key: (
    <>
      <circle cx="8" cy="15.5" r="4.5" />
      <path d="M11.3 12.2L20 3.5M16 7.5l3 3M13.3 10.2l2 2" />
    </>
  ),
  /** Extra: the locked Vault. */
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9.5" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  /** Extra: a login in the Vault. */
  person: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
    </>
  ),
  /** Extra: a token in the Vault. */
  asterisk: <path d="M12 5v14M6 8.5l12 7M18 8.5l-12 7" />,
  /** Rail: Autopilot (extra): two stages, the way forward and the loop back. */
  autopilot: (
    <>
      <rect x="3" y="3" width="8" height="6" rx="1.5" />
      <rect x="13" y="15" width="8" height="6" rx="1.5" />
      <path d="M7 9v8a1 1 0 0 0 1 1h5" />
      <path d="M11 16l2 2-2 2" />
      <path d="M17 15V7a1 1 0 0 0-1-1h-5" />
    </>
  ),
  /** Rail: Extension marketplace. */
  marketplace: (
    <>
      <rect x="3" y="3" width="8" height="8" rx="1.5" />
      <rect x="3" y="13" width="8" height="8" rx="1.5" />
      <rect x="13" y="13" width="8" height="8" rx="1.5" />
      <path d="M17 3v8" />
      <path d="M13 7h8" />
    </>
  ),
  /** Rail: Settings. */
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4" />
    </>
  ),
  'chevron-left': <path d="M15 6l-6 6 6 6" />,
  'chevron-right': <path d="M9 6l6 6-6 6" />,
  terminal: (
    <>
      <path d="M4 6l6 6-6 6" />
      <path d="M12 18h8" />
    </>
  ),
  pause: <path d="M8 5v14M16 5v14" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  'alert-circle': (
    <>
      <path d="M12 8v5M12 16.5v.5" />
      <circle cx="12" cy="12" r="9" />
    </>
  ),
  /** The "!" alone, for a filled circle. */
  exclamation: <path d="M12 5v9M12 18.5v.5" />,
  warning: (
    <>
      <path d="M12 4l9 16H3z" />
      <path d="M12 10v4M12 17v.5" />
    </>
  ),
  'arrow-up': (
    <>
      <path d="M12 19V5" />
      <path d="M6 11l6-6 6 6" />
    </>
  ),
  'arrow-down': (
    <>
      <path d="M12 5v14" />
      <path d="M6 13l6 6 6-6" />
    </>
  ),
  check: <path d="M5 12l5 5 9-10" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  /** "All projects" scope row. */
  projects: (
    <>
      <rect x="3" y="4" width="18" height="6" rx="1.5" />
      <rect x="3" y="14" width="18" height="6" rx="1.5" />
    </>
  ),
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  /** Subagent row on tiles. */
  subagents: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="12" r="2" />
      <path d="M6 7v10" />
      <path d="M6 9c0 3 4 3 10 3" />
    </>
  ),
  // ---- extra (not on the canvas, same style) ----
  'chevron-down': <path d="M6 9l6 6 6-6" />,
  'chevron-up': <path d="M6 15l6-6 6 6" />,
  /** Minimize a dialog to a docked tab (Spawn). */
  minimize: <path d="M6 18h12" />,
  /** Restore a docked tab to its dialog (Spawn): a window outline. */
  restore: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M4 9h16" />
    </>
  ),
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  play: <path d="M7 5l12 7-12 7z" />,
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" />
      <path d="M20 20v-4h-4" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11" />
      <path d="M7 10l5 5 5-5" />
      <path d="M5 20h14" />
    </>
  ),
  'external-link': (
    <>
      <path d="M14 4h6v6" />
      <path d="M20 4l-9 9" />
      <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </>
  ),
  /** Extra: a Filter button (Artifacts on a phone): lines that get shorter. */
  filter: <path d="M4 7h16M7 12h10M10 17h4" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" />,
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16" />
      <path d="M10 11v6M14 11v6" />
      <path d="M6 7l1 13h10l1-13" />
      <path d="M9 7V4h6v3" />
    </>
  ),
  /** Extra: Archive / Archived agents (a box with a lid). */
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" />
      <path d="M10 12h4" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </>
  ),
  /** Extra: "Attach file" on prompt inputs (Focus composer, Wall reply, Spawn goal). */
  paperclip: <path d="M20.5 11.5l-8.1 8.1a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" />,
  branch: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="7" r="2" />
      <path d="M6 7v10" />
      <path d="M18 9c0 5-12 3-12 8" />
    </>
  ),
  /** Files tree: collapse every folder. */
  'collapse-all': (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M8 12h8" />
    </>
  ),
  /** Files tree: expand the loaded folders. */
  'expand-all': (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M8 12h8M12 8v8" />
    </>
  ),
  /** Files tree: reveal the active file. */
  locate: (
    <>
      <circle cx="12" cy="12" r="6" />
      <circle cx="12" cy="12" r="1.5" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
    </>
  ),
  /** Extra: Files tree › New file. */
  // A page under a magnifier: Research with an agent… (research.md).
  research: (
    <>
      <path d="M13 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h5" />
      <path d="M13 3l5 5v2" />
      <circle cx="16" cy="15" r="3.5" />
      <path d="M18.5 17.5L21 20" />
    </>
  ),
  'file-plus': (
    <>
      <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" />
      <path d="M14 3v5h5" />
      <path d="M12 11v6M9 14h6" />
    </>
  ),
  /** Extra: Files tree › New folder. */
  'folder-plus': (
    <>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M12 10v6M9 13h6" />
    </>
  ),
  /** Extra: Discard changes (VS Code's curved arrow back). */
  /** Extra: History (an artifact's earlier conversations): a clock with a back arrow. */
  history: (
    <>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" />
      <path d="M3 3.5V8h4.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </>
  ),
  /** Extra: Swap (Compare's From and To): two opposed arrows. */
  swap: (
    <>
      <path d="M4 8h15M15 4l4 4-4 4" />
      <path d="M20 16H5M9 12l-4 4 4 4" />
    </>
  ),
  /** Extra: Rename. */
  pencil: (
    <>
      <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z" />
      <path d="M13.5 6.5l4 4" />
    </>
  ),
  /** Extra: Preview (Markdown in Files). */
  eye: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  /** Extra: Cut. */
  scissors: (
    <>
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M8.1 8.1L20 20M8.1 15.9L20 4" />
    </>
  ),
  /** Extra: Paste. */
  clipboard: (
    <>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <rect x="9" y="2.5" width="6" height="3.5" rx="1" />
    </>
  ),
  /** Files search: replace. */
  replace: (
    <>
      <path d="M4 7h11" />
      <path d="M12 4l3 3-3 3" />
      <path d="M20 17H9" />
      <path d="M12 14l-3 3 3 3" />
    </>
  ),
  /** Files search: replace all. */
  'replace-all': (
    <>
      <path d="M4 5h11" />
      <path d="M12 2l3 3-3 3" />
      <path d="M4 11h11" />
      <path d="M20 19H9" />
      <path d="M12 16l-3 3 3 3" />
    </>
  ),
  /** Files editor: changes in one column (removed lines above added ones). */
  'diff-unified': (
    <>
      <rect x="4" y="3.5" width="16" height="17" rx="2" />
      <path d="M8 9h8" />
      <path d="M8 15h8M12 12v6" />
    </>
  ),
  /** Files editor: changes side by side (before | after). */
  'diff-split': (
    <>
      <rect x="3" y="3.5" width="18" height="17" rx="2" />
      <path d="M12 3.5v17" />
      <path d="M6 12h3" />
      <path d="M15 12h3M16.5 10.5v3" />
    </>
  ),
  /** Extra. Files image viewer: Edit image. */
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="9.5" r="1.6" />
      <path d="M21 16l-5-5-9 9" />
    </>
  ),
  /** Extra. Files image tools: Crop. */
  crop: (
    <>
      <path d="M6 2v14a2 2 0 0 0 2 2h14" />
      <path d="M18 22V8a2 2 0 0 0-2-2H2" />
    </>
  ),
  /** Extra. Files image viewer: zoom in. */
  'zoom-in': (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4M8 11h6M11 8v6" />
    </>
  ),
  /** Extra. Files image viewer: zoom out. */
  'zoom-out': (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4M8 11h6" />
    </>
  ),
  /** Extra. Status bar: notifications on. */
  bell: (
    <>
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </>
  ),
  /** Extra. Status bar: notifications paused (Do not disturb). */
  'bell-off': (
    <>
      <path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" />
      <path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      <path d="M2 2l20 20" />
    </>
  ),
  /** Extra. Comment on a selection (Focus › Plan: comment on the plan). */
  comment: (
    <>
      <path d="M20 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z" />
      <path d="M8 8.5h8M8 12h5" />
    </>
  ),
  /** Extra: the Layers panel (stacked sheets). */
  layers: (
    <>
      <path d="M12 3l9 5-9 5-9-5z" />
      <path d="M3 13l9 5 9-5" />
    </>
  ),
  /** Extra: hidden in the preview (Layers). */
  'eye-off': (
    <>
      <path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3 3.8M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" />
    </>
  ),
  /** Extra: rotate the device (Preview › Size › Landscape). */
  rotate: (
    <>
      <rect x="3" y="11" width="14" height="9" rx="1.5" />
      <path d="M13 4h2a5 5 0 0 1 5 5v2M18 9l2 2 2-2" />
    </>
  ),
  /** Extra: a frame or section (Layers row). */
  frame: (
    <>
      <path d="M7 3v18M17 3v18M3 7h18M3 17h18" />
    </>
  ),
  /** Extra: a text layer. */
  text: (
    <>
      <path d="M5 6V4h14v2M12 4v16M9 20h6" />
    </>
  ),
  /** Extra: a button layer. */
  button: (
    <>
      <rect x="3" y="7" width="18" height="10" rx="3" />
      <path d="M8 12h8" />
    </>
  ),
  /** Extra: a field layer (input). */
  input: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2" />
      <path d="M7 9.5v5" />
    </>
  ),
  /** Extra: an SVG layer (vector). */
  vector: (
    <>
      <path d="M5 19C8 9 16 15 19 5" />
      <rect x="3" y="17" width="4" height="4" rx="1" />
      <rect x="17" y="3" width="4" height="4" rx="1" />
    </>
  ),
  /** Extra: align left edges (canvas Align). */
  'align-left': (
    <>
      <path d="M4 3v18" />
      <rect x="8" y="6" width="12" height="4" rx="1" />
      <rect x="8" y="14" width="7" height="4" rx="1" />
    </>
  ),
  /** Extra: align horizontal centres. */
  'align-center': (
    <>
      <path d="M12 3v18" />
      <rect x="5" y="6" width="14" height="4" rx="1" />
      <rect x="8" y="14" width="8" height="4" rx="1" />
    </>
  ),
  /** Extra: align right edges. */
  'align-right': (
    <>
      <path d="M20 3v18" />
      <rect x="4" y="6" width="12" height="4" rx="1" />
      <rect x="9" y="14" width="7" height="4" rx="1" />
    </>
  ),
  /** Extra: align top edges. */
  'align-top': (
    <>
      <path d="M3 4h18" />
      <rect x="6" y="8" width="4" height="12" rx="1" />
      <rect x="14" y="8" width="4" height="7" rx="1" />
    </>
  ),
  /** Extra: align vertical centres. */
  'align-middle': (
    <>
      <path d="M3 12h18" />
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="8" width="4" height="8" rx="1" />
    </>
  ),
  /** Extra: align bottom edges. */
  'align-bottom': (
    <>
      <path d="M3 20h18" />
      <rect x="6" y="4" width="4" height="12" rx="1" />
      <rect x="14" y="9" width="4" height="7" rx="1" />
    </>
  ),
  /** Extra: distribute horizontally (equal spacing). */
  'distribute-horizontal': (
    <>
      <path d="M3 4v16M21 4v16" />
      <rect x="9" y="7" width="6" height="10" rx="1" />
    </>
  ),
  /** Extra: distribute vertically (equal spacing). */
  'distribute-vertical': (
    <>
      <path d="M4 3h16M4 21h16" />
      <rect x="7" y="9" width="10" height="6" rx="1" />
    </>
  ),
  /** Extra: the orchestrator's top bar button (ADR 0059): a voice wave in a speech bubble. */
  orchestrator: (
    <>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4 4v-4h0.5A2.5 2.5 0 0 1 4 13.5z" />
      <path d="M8.5 8v3M12 6.5v6M15.5 8v3" />
    </>
  ),
  /** Extra: open a side panel that a narrow window hides. */
  'panel-right': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </>
  ),
  /** Extra: pin a panel as a sidebar. */
  pin: (
    <>
      <path d="M9 3h6l-1 6 4 4H6l4-4z" />
      <path d="M12 13v8" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof P;
export const ICON_NAMES = Object.keys(P) as IconName[];

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  /** Pixel size (width and height). Default 18 (rail, header); canvas also uses 13–16. */
  size?: number;
  /** When set, the icon is announced with this label instead of being aria-hidden. */
  title?: string;
}

export function Icon({ name, size = 18, title, className, style, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={cn('ico', className)}
      style={{ width: size, height: size, ...style }}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      aria-label={title}
      focusable="false"
      {...rest}
    >
      {P[name]}
    </svg>
  );
}
