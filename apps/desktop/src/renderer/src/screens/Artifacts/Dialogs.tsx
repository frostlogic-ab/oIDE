/**
 * New artifact (one dialog; it ends with the new artifact selected), the Rename and Delete confirms and
 * Move to repository… / Move to Personal… (MoveArtifactDialog); Move to folder… (MoveToFolderDialog, for an artifact or
 * a folder) and Delete folder… (DeleteFolderDialog), from the grid's right-click menus (screen-artifacts.md › Folders).
 *
 * Artifacts are mostly made in oIDE, so the dialog opens on creating one (`artifacts.create`): a
 * title, a kind, where it lives. Importing is the secondary path, behind "Import it from" at the
 * bottom, with two sources:
 * - A claude.ai or Figma link: oIDE never downloads claude.ai or Figma content. `artifacts.importLink`
 *   creates the artifact with no files yet and starts an agent (the user's own `claude` CLI, in the
 *   chosen project) that reads the link with its claude.ai tools (ADR 0014), or a Figma frame with
 *   the Figma tools of its connectors (ADR 0047), and hands the files back. A Figma frame is a design.
 * - Files: picked files or a folder (`dialog.pickArtifactFiles`) or dropped files, through
 *   `artifacts.importFiles`; dropped images (the drop bridge gives no path for them) are added with
 *   `artifacts.writeFiles` right after. Files dropped on the dialog (or the grid) open the import. In web mode
 *   those pickers show the server's files, so a real file input beside them takes files of the phone or
 *   computer the browser runs on (deviceFiles.ts, `uploads`).
 * The primary button stays disabled until the choice can go, with the reason beside it as its
 * `aria-describedby`.
 *
 * Creating a design can start from something (Start from): screenshots pasted, dropped or added (Add
 * image), a Sketch, and a description (Describe it). With any of them, Create makes the design, keeps
 * the images in it under `references/`, and starts its agent with them (`artifacts.startAgent`,
 * startDesign.ts); the screen then opens it on the Agent panel. The title is then optional (derived
 * from the description or the first image), and Ctrl/Cmd+Enter creates from any field. Start from takes
 * images only: a drop of nothing but images (on the grid or the dialog) opens New design with them
 * attached; a drop with any other file opens the Files import as before. Closing with a description or
 * images in Start from asks "Discard this design brief?" first.
 *
 * A Figma link is checked before Retrieve: main asks the user's CLI (`claude mcp list`) whether it has a
 * Figma MCP server (`artifacts.figmaConnector`), and a missing or signed-out one is shown with the fix
 * before any agent starts ("Retrieve anyway" skips it; a check that cannot answer never blocks).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { classifyDesignLink, ARTIFACT_FOLDER_LIMITS, type AgentSummary, type ArtifactFolder, type ArtifactFolderContents, type ArtifactKind, type CommandOutput, type ArtifactMeta, type FigmaConnectorStatus, type MessageAttachment, type Project } from '@oide/protocol';
import { Button, Dialog, Icon, IconButton, cn, SegmentedControl, Select, Spinner, TextArea, TextField } from '@oide/ui';
import { AttachFileButton, AttachmentTray, SketchButton, useAttachments, type AttachmentsState } from '../../components/Attachments';
import { isImageType } from '../../lib/attachments';
import { ipcErrorMessage, modEnterLabel, oide } from '../../lib/bridge';
import { isWebMode } from '../../lib/web/bridge';
import { toast } from '../../stores/ui';
import { useFileDrop, type DropResult, type DroppedFiles, type DroppedImage } from './drop';
import { readDeviceFiles, type DeviceFile } from './deviceFiles';
import { firstNames } from './selection';
import { KIND_LABEL, baseName, derivedDesignTitle, entryCandidates, hasReference, kindFromFiles, referenceBrief, referenceFrom, validateTitle, type DesignReference } from './model';
import { startDesign } from './startDesign';
import { moveTarget, type MoveTarget } from './move';
import { contentsPhrase, folderDeleteLabel, folderDeleteText, folderTree, repoRemovalNote, subtreeOf } from './folders';

type Location = 'repo' | 'app-data';
/** 'blank' is creating a new artifact in oIDE (the default); 'link' and 'files' are the imports. */
export type StartFrom = 'link' | 'files' | 'blank';
type ImportFrom = Exclude<StartFrom, 'blank'>;

const IMPORT_OPTIONS: ReadonlyArray<{ value: ImportFrom; label: string }> = [
  { value: 'link', label: 'A claude.ai or Figma link' },
  { value: 'files', label: 'Files' },
];
const KIND_OPTIONS = (['design', 'doc', 'whiteboard', 'board'] as const).map((k) => ({ value: k, label: KIND_LABEL[k] }));
/** A link is never a kanban board (boards are oIDE's own, ADR 0022). */
const LINK_KIND_OPTIONS = KIND_OPTIONS.filter((o) => o.value !== 'board');

/** Where a new artifact lives unless the user picks: a blank one in the project's repo, others personal. */
const defaultLocation = (from: StartFrom, projectId: string): Location => (from === 'blank' && projectId ? 'repo' : 'app-data');

/** "Where it lives": repo (.oide/artifacts, shared through git) or personal (app data). `legend`: Research's "Keep it in". */
export function LocationField({ value, onChange, hasProject, legend = 'Where it lives' }: { value: Location; onChange: (l: Location) => void; hasProject: boolean; legend?: string }) {
  const name = useId();
  const opts: Array<{ v: Location; label: string; desc: string; disabled?: boolean }> = [
    { v: 'repo', label: "In the project's repo", desc: 'Saved in .oide/artifacts/ and shared with your team through git.', disabled: !hasProject },
    { v: 'app-data', label: 'Personal', desc: 'Kept in oIDE on this computer only.' },
  ];
  return (
    <fieldset className="m-0 p-0 border-0 flex flex-col gap-2">
      <legend className="text-[12px] font-semibold text-ink-2 mb-2">{legend}</legend>
      {opts.map((o) => (
        <label key={o.v} className={`flex items-start gap-2 text-[13px] touch:min-h-11 ${o.disabled ? 'opacity-50' : 'cursor-pointer'}`}>
          <input type="radio" name={name} value={o.v} checked={value === o.v} disabled={o.disabled} onChange={() => onChange(o.v)} className="accent-accent mt-[3px]" />
          <span className="flex flex-col gap-0.5">
            <span>{o.label}</span>
            <span className="text-[12px] text-ink-3">{o.disabled ? 'Pick a project first.' : o.desc}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <span role="alert" className="text-[12px] text-bad">
      {children}
    </span>
  );
}

/** What the Files choice holds: picked or dropped files (by path), dropped images (inline), or a folder. */
interface Chosen {
  files: Array<{ path: string; name: string }>;
  images: DroppedImage[];
  /** Web mode: files of the phone or computer the browser runs on (deviceFiles.ts). */
  device: DeviceFile[];
  folder: string | null;
}
const NOTHING: Chosen = { files: [], images: [], device: [], folder: null };

function withFiles(c: Chosen, files: Chosen['files'], images: DroppedImage[] = []): Chosen {
  const paths = new Set(c.files.map((f) => f.path));
  const names = new Set(c.images.map((i) => i.name));
  const newFiles = files.filter((f) => !paths.has(f.path) && Boolean(paths.add(f.path)));
  const newImages = images.filter((i) => !names.has(i.name) && Boolean(names.add(i.name)));
  return { ...c, folder: null, files: [...c.files, ...newFiles], images: [...c.images, ...newImages] };
}

/** A claude.ai or Figma link checked live: the classifier's reason once it parses (or after blur), else nothing. */
function useLinkCheck(raw: string, touched: boolean) {
  const link = raw.trim();
  const info = useMemo(() => (link ? classifyDesignLink(link) : null), [link]);
  const error = info && !info.ok ? info.reason : undefined;
  // A half-typed link is not an error yet; one that parses but is not an artifact link is.
  const shown = error !== undefined && (touched || error !== 'Not a valid link.') ? error : undefined;
  /** A Figma frame (ADR 0047): always a design. */
  const figma = Boolean(info?.ok && info.source === 'figma');
  return { link, error, shown, figma };
}

/** Dropped images (the drop bridge's inline images) as Start from attachments. */
const asAttachments = (images: readonly DroppedImage[]): MessageAttachment[] => images.map((i) => ({ kind: 'image', mediaType: i.mediaType, dataBase64: i.dataBase64, name: i.name }));

/** A drop of nothing but images (no file by path): it starts a design (Start from) instead of an import. */
export const onlyImages = (d: Pick<DroppedFiles, 'files' | 'images'>): boolean => d.files.length === 0 && d.images.length > 0;

type FigmaCheck = { state: 'idle' } | { state: 'checking' } | FigmaConnectorStatus;

/**
 * The Figma connector of the user's CLI (ADR 0047), asked of main once a Figma link is in the field
 * (and again on Check again). A check that fails is `unknown`: it never blocks Retrieve.
 */
function useFigmaConnector(active: boolean, projectId: string) {
  const [check, setCheck] = useState<FigmaCheck>({ state: 'idle' });
  const run = useRef(0);
  const ask = (refresh: boolean) => {
    const n = ++run.current;
    setCheck({ state: 'checking' });
    oide.invoke('artifacts.figmaConnector', { ...(projectId ? { projectId } : {}), ...(refresh ? { refresh } : {}) }).then(
      (r) => n === run.current && setCheck(r),
      () => n === run.current && setCheck({ state: 'unknown' }),
    );
  };
  useEffect(() => {
    if (!active) {
      run.current++;
      setCheck({ state: 'idle' });
      return;
    }
    ask(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `ask` is recreated each render; the check follows the link and the project only.
  }, [active, projectId]);
  /** The connector is not usable (missing, waiting for sign-in, failing): Retrieve waits for the fix or "Retrieve anyway". */
  const blocked = check.state === 'missing' || check.state === 'needs-auth' || check.state === 'failed';
  return { check, blocked, checking: check.state === 'checking', recheck: () => ask(true) };
}

export interface NewArtifactDialogProps {
  open: boolean;
  onClose: () => void;
  projects: Project[];
  defaultProjectId?: string;
  /** The kind a new artifact starts on; Doc when unset. */
  defaultKind?: ArtifactKind;
  /** The title a new artifact starts with; empty when unset. */
  defaultTitle?: string | undefined;
  /**
   * The new artifact. `agent` is set when it started from a reference (Start from): the design's agent,
   * or `null` when it could not start (a toast said why). Either way the screen opens it on the Agent panel.
   */
  onCreated: (meta: ArtifactMeta, agent?: AgentSummary | null) => void;
  /**
   * Files dropped on the Artifacts grid: the dialog opens on Files with them chosen, or, when they are
   * all images, on New design with them attached to Start from.
   */
  initialDrop?: DroppedFiles | null;
}

export function NewArtifactDialog({ open, onClose, projects, defaultProjectId, defaultKind = 'doc', defaultTitle = '', onCreated, initialDrop }: NewArtifactDialogProps) {
  const [from, setFrom] = useState<StartFrom>('blank');
  const [url, setUrl] = useState('');
  const [urlTouched, setUrlTouched] = useState(false);
  const [cameFrom, setCameFrom] = useState('');
  const [cameFromTouched, setCameFromTouched] = useState(false);
  const [title, setTitle] = useState(defaultTitle);
  /** Link and Files: '' detects the kind. */
  const [kind, setKind] = useState<ArtifactKind | ''>('');
  const [blankKind, setBlankKind] = useState<ArtifactKind>(defaultKind);
  const [chosen, setChosen] = useState<Chosen>(NOTHING);
  const [problems, setProblems] = useState<string[]>([]);
  const [entry, setEntry] = useState('');
  const [projectId, setProjectId] = useState(defaultProjectId ?? '');
  const [location, setLocation] = useState<Location>('app-data');
  const [locationPicked, setLocationPicked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Start from (designs): Describe it, and the images (pasted, dropped, Add image, Sketch). */
  const [describe, setDescribe] = useState('');
  const atts = useAttachments({ disabled: busy, imagesOnly: true });
  /** "Discard this design brief?" is open. */
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  /** Retrieve anyway: the user goes on without the Figma connector the check did not find. */
  const [figmaOverride, setFigmaOverride] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const deviceInput = useRef<HTMLInputElement>(null);
  /** Files from this device being read. */
  const [reading, setReading] = useState(false);
  /** Counts resets: files still being read when the dialog closed are dropped. */
  const use = useRef(0);
  const web = isWebMode();
  /** The first field of the current choice (one stable ref, so switching choices doesn't move focus). */
  const firstField = useRef<HTMLElement | null>(null);
  /** Set when the user moves between creating and importing: the button they pressed goes away. */
  const focusFirst = useRef(false);
  const reasonId = useId();
  const listId = useId();

  const linkCheck = useLinkCheck(url, urlTouched);
  const cameFromCheck = useLinkCheck(cameFrom, cameFromTouched);
  const figma = useFigmaConnector(open && from === 'link' && linkCheck.figma && !linkCheck.error, projectId);

  // Start each use from the current scope (the dialog stays mounted between uses), on creating a
  // new artifact: importing is the exception. A layout effect, so a drop opens straight on the
  // Files import instead of flashing the create form first.
  useLayoutEffect(() => {
    if (!open) return;
    const p = defaultProjectId ?? '';
    // Screenshots alone start a design (Start from); anything else dropped is an import.
    const designFromDrop = initialDrop ? onlyImages(initialDrop) : false;
    const start: StartFrom = initialDrop && !designFromDrop ? 'files' : 'blank';
    setFrom(start);
    setProjectId(p);
    setLocationPicked(false);
    setLocation(defaultLocation(start, p));
    if (initialDrop && designFromDrop) {
      setBlankKind('design');
      atts.add(asAttachments(initialDrop.images), initialDrop.problems);
    } else if (initialDrop) {
      setChosen((c) => withFiles(c, initialDrop.files, initialDrop.images));
      setProblems(initialDrop.problems);
    } else setBlankKind(defaultKind);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `atts.add` is stable; this runs once per opening (or new drop).
  }, [open, defaultProjectId, defaultKind, initialDrop]);

  // Its own effect: a drop on the open dialog keeps a title typed so far.
  useLayoutEffect(() => {
    if (open) setTitle(defaultTitle);
  }, [open, defaultTitle]);

  useEffect(() => {
    if (!focusFirst.current) return;
    focusFirst.current = false;
    firstField.current?.focus();
  }, [from]);

  const reset = () => {
    use.current++;
    setReading(false);
    setUrl('');
    setUrlTouched(false);
    setCameFrom('');
    setCameFromTouched(false);
    setTitle('');
    setKind('');
    setBlankKind(defaultKind);
    setChosen(NOTHING);
    setProblems([]);
    setEntry('');
    setError(null);
    setDescribe('');
    setFigmaOverride(false);
    setConfirmDiscard(false);
    atts.clear();
  };
  const close = () => {
    reset();
    onClose();
  };
  /** What Start from holds (a description, images or sketches): closing asks before throwing it away. */
  const hasBrief = describe.trim() !== '' || atts.items.length > 0;
  /** Esc, the × and Cancel: a design brief is never cleared without a question. */
  const requestClose = () => {
    if (hasBrief && !busy) setConfirmDiscard(true);
    else close();
  };

  const switchTo = (f: StartFrom) => {
    setFrom(f);
    setError(null);
    if (!locationPicked) setLocation(defaultLocation(f, projectId));
  };
  /** Between creating and importing: focus moves to the first field of the other form. */
  const changeMode = (f: StartFrom) => {
    focusFirst.current = true;
    switchTo(f);
  };
  const importing = from !== 'blank';

  // A stray click on the scrim only closes a pristine form; once anything is typed, chosen or
  // attached it would throw that away (Esc, the × and Cancel still close).
  const pristine =
    !url &&
    !cameFrom &&
    title === defaultTitle &&
    !kind &&
    blankKind === defaultKind &&
    !chosen.folder &&
    !chosen.files.length &&
    !chosen.images.length &&
    !chosen.device.length &&
    !locationPicked &&
    !describe &&
    !atts.items.length &&
    projectId === (defaultProjectId ?? '');

  /** Start from shows for a new design; what is in it goes to the design's agent. */
  const startsFrom = from === 'blank' && blankKind === 'design';
  const sketches = atts.items.filter((i) => i.key in atts.sketches).length;
  const reference: DesignReference = { text: describe, images: atts.items.length - sketches, sketches };
  const withAgent = startsFrom && hasReference(reference);
  /** A design with a brief may go without a title: one is derived from the description or the first image. */
  const imageNames = atts.items.filter((i) => !(i.key in atts.sketches)).flatMap((i) => (i.attachment.kind === 'image' && i.attachment.name ? [i.attachment.name] : []));
  const derivedTitle = withAgent ? derivedDesignTitle(describe, imageNames) : '';
  const figmaBlocked = from === 'link' && linkCheck.figma && !linkCheck.error && !figmaOverride && figma.blocked;

  const names = useMemo(() => [...chosen.files, ...chosen.device, ...chosen.images].map((f) => f.name), [chosen]);
  // A board.json may be a kanban board or an Excalidraw scene: unless a page makes it a design, main
  // decides from its content.
  const guess = names.length ? kindFromFiles(names) : undefined;
  const detected = guess !== 'design' && names.some((n) => n.toLowerCase() === 'board.json') ? undefined : guess;
  const filesKind = kind || detected;
  const pages = useMemo(() => (filesKind === 'design' && !chosen.folder ? entryCandidates(names) : []), [filesKind, chosen.folder, names]);
  const opensOn = pages.includes(entry) ? entry : (pages[0] ?? '');

  const reason: string | undefined =
    from === 'link'
      ? !linkCheck.link
        ? 'Paste a claude.ai or Figma link first.'
        : linkCheck.error
          ? 'Fix the link first.'
          : !projectId
            ? projects.length
              ? 'Choose the project the agent runs in.'
              : 'Add a project first: the agent runs in one.'
            : linkCheck.figma && figma.checking && !figmaOverride
              ? 'Checking the Figma connector first…'
              : figmaBlocked
                ? 'Connect Figma in Claude Code first, or retrieve anyway.'
                : undefined
      : from === 'files'
        ? reading
          ? 'Reading the files…'
          : !chosen.files.length && !chosen.device.length && !chosen.folder
            ? chosen.images.length
              ? "Add a page or another file too, or use Choose files… for images: a drop doesn't give oIDE an image's file path."
              : web
                ? 'Choose files first.'
                : 'Choose or drop files first.'
            : cameFromCheck.error
              ? 'Fix the link it came from, or clear it.'
              : undefined
        : !title.trim() && !withAgent
          ? startsFrom
            ? 'Give it a title, or describe it or add an image first.'
            : 'Give it a title first.'
          : withAgent && !projectId
            ? projects.length
              ? "Choose a project: the design's agent runs in one."
              : "Add a project first: the design's agent runs in one."
            : startsFrom && atts.busy
              ? 'Attaching…'
              : undefined;

  // A drop of nothing but images starts a design (Start from), unless files are already chosen for an
  // import or a link is being imported; a drop with any other file opens the Files import.
  const imagesStartDesign = from === 'blank' || (from === 'files' && !chosen.files.length && !chosen.device.length && !chosen.folder && !chosen.images.length);
  const startDesignWith = () => {
    if (startsFrom) return;
    switchTo('blank');
    setBlankKind('design');
  };
  const addDrop = (r: DropResult) => {
    setError(null);
    // Images the page could not tell apart before the bridge read them (no MIME type): the same rule.
    if (!('error' in r) && imagesStartDesign && onlyImages(r)) {
      startDesignWith();
      atts.add(asAttachments(r.images), r.problems);
      return;
    }
    switchTo('files');
    if ('error' in r) return setProblems([r.error]);
    setChosen((c) => withFiles(c, r.files, r.images));
    setProblems(r.problems);
  };
  const fileDrop = useFileDrop(addDrop, busy);
  const dragging = fileDrop.dragging;
  const dropProps = {
    ...fileDrop.dropProps,
    onDrop: (e: DragEvent<HTMLElement>) => {
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (imagesStartDesign && !busy && files.length > 0 && files.every((f) => isImageType(f.type))) {
        e.preventDefault();
        e.stopPropagation();
        fileDrop.cancel();
        startDesignWith();
        void atts.addFiles(files);
        return;
      }
      fileDrop.dropProps.onDrop(e);
    },
  };

  const pick = async (folder: boolean) => {
    setError(null);
    try {
      const paths = await oide.invoke('dialog.pickArtifactFiles', { folder });
      if (!paths.length) return;
      setProblems([]);
      if (folder) setChosen({ ...NOTHING, folder: paths[0]! });
      else setChosen((c) => withFiles(c, paths.map((path) => ({ path, name: baseName(path) }))));
    } catch (err) {
      setError(ipcErrorMessage(err));
    }
  };

  /** Files from this device: added to the picked ones, instead of a chosen folder. */
  const pickDevice = async (files: File[]) => {
    if (!files.length) return;
    const mine = use.current;
    setError(null);
    setReading(true);
    const had = chosen.folder ? NOTHING : chosen;
    const r = await readDeviceFiles(files, { names: [...had.files, ...had.device, ...had.images].map((f) => f.name), device: had.device });
    if (mine !== use.current) return;
    setReading(false);
    setProblems(r.problems);
    if (r.files.length) setChosen((c) => ({ ...c, folder: null, device: [...c.device, ...r.files] }));
  };

  const removeChosen = (key: string) =>
    setChosen((c) =>
      key === c.folder
        ? NOTHING
        : { ...c, files: c.files.filter((f) => f.path !== key), device: c.device.filter((f) => `device:${f.name}` !== key), images: c.images.filter((i) => `image:${i.name}` !== key) },
    );

  const submit = async () => {
    setUrlTouched(true);
    if (reason || busy) return;
    setBusy(true);
    setError(null);
    const location_ = projectId ? location : ('app-data' as const);
    const titled = title.trim() ? { title: title.trim() } : {};
    try {
      let meta: ArtifactMeta;
      if (from === 'link') {
        const linkKind = linkCheck.figma ? 'design' : kind;
        meta = await oide.invoke('artifacts.importLink', { url: linkCheck.link, ...titled, ...(linkKind ? { kind: linkKind } : {}), projectId, location: location_ });
        toast(`Retrieving ${meta.title} with an agent. You can follow it on the Agents screen.`, 'info');
      } else if (from === 'files') {
        meta = await oide.invoke('artifacts.importFiles', {
          filePaths: chosen.files.map((f) => f.path),
          ...(chosen.folder ? { folderPath: chosen.folder } : {}),
          ...(chosen.device.length ? { uploads: chosen.device.map(({ name, dataBase64 }) => ({ name, dataBase64 })) } : {}),
          ...(pages.length > 1 && opensOn ? { entry: opensOn } : {}),
          ...(cameFromCheck.link ? { url: cameFromCheck.link } : {}),
          ...titled,
          ...(kind ? { kind } : {}),
          ...(projectId ? { projectId } : {}),
          location: location_,
        });
        if (chosen.images.length) {
          try {
            meta = await oide.invoke('artifacts.writeFiles', {
              id: meta.id,
              files: chosen.images.map((i) => ({ path: i.name, encoding: 'base64' as const, data: i.dataBase64 })),
              baseVersion: meta.version,
              note: 'Added the dropped images',
            });
          } catch (err) {
            toast(`Created ${meta.title}, but couldn't add the dropped images: ${ipcErrorMessage(err)}`, 'error');
          }
        }
      } else if (withAgent) {
        const started = await startDesign({
          title: title.trim() || derivedTitle,
          projectId,
          location: location_,
          from: referenceFrom(reference),
          text: referenceBrief(reference),
          attachments: atts.attachments,
          keepReferences: true,
        });
        if (started.error) toast(`Created ${started.meta.title}, but its agent couldn't start: ${started.error}`, 'error');
        if (started.referencesError) toast(`Created ${started.meta.title}, but couldn't keep the reference images in it: ${started.referencesError}`, 'error');
        reset();
        onCreated(started.meta, started.agent);
        return;
      } else {
        meta = await oide.invoke('artifacts.create', { title: title.trim(), kind: blankKind, ...(projectId ? { projectId } : {}), location: location_ });
      }
      reset();
      onCreated(meta);
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const projectField =
    from === 'link' ? (
      <Select
        label="Project"
        hint="The agent runs in this project."
        options={[
          ...(projectId ? [] : [{ value: '', label: projects.length ? 'Choose a project' : 'No projects yet', disabled: true }]),
          ...projects.map((p) => ({ value: p.id, label: p.name })),
        ]}
        value={projectId}
        onChange={(e) => setProjectId(e.target.value)}
      />
    ) : (
      <Select
        label="Project"
        options={[{ value: '', label: 'No project' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
        value={projectId}
        onChange={(e) => {
          // No project: personal only. Picking one after "No project" goes back to the default.
          if (!e.target.value) setLocation('app-data');
          else if (!projectId && !locationPicked) setLocation(defaultLocation(from, e.target.value));
          setProjectId(e.target.value);
        }}
      />
    );

  const chosenRows = [
    ...(chosen.folder ? [{ key: chosen.folder, name: chosen.folder, title: chosen.folder }] : []),
    ...chosen.files.map((f) => ({ key: f.path, name: f.name, title: f.path })),
    ...chosen.device.map((f) => ({ key: `device:${f.name}`, name: f.name, title: `${f.name} (from this device)` })),
    ...chosen.images.map((i) => ({ key: `image:${i.name}`, name: i.name, title: `${i.name} (dropped image)` })),
  ];
  const chosenSummary = chosen.folder
    ? 'A folder: every file in it, keeping its subfolders.'
    : chosenRows.length
      ? `${chosenRows.length} ${chosenRows.length === 1 ? 'file' : 'files'}`
      : 'Pages, styles, images, Markdown or a board. Up to 500 files, 10 MB each.';
  const setFirst = (el: HTMLElement | null) => {
    firstField.current = el;
  };
  /** Ctrl/Cmd+Enter creates (or imports) from any field, the description included. */
  const onFormKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
    // The Sketch dialog is a portal: its keys bubble here through React but are not this form's.
    if (!(e.target instanceof Node) || !formRef.current?.contains(e.target)) return;
    e.preventDefault();
    void submit();
  };

  return (
    <>
      <Dialog
        open={open && !confirmDiscard}
        onClose={requestClose}
        title="New artifact"
        description={
          importing ? 'Bring in a design, doc or whiteboard you already have, from claude.ai, Figma or files.' : 'A design, doc, whiteboard or kanban board that you and your agents can read and edit.'
        }
        width={560}
        showClose
        dismissOnScrim={pristine && !busy}
        initialFocus={firstField}
        footer={
          <>
            {reason && (
              <span id={reasonId} className="mr-auto self-center text-[12px] text-ink-3 leading-[1.45] min-w-0">
                {reason}
              </span>
            )}
            <Button size={32} onClick={requestClose}>
              Cancel
            </Button>
            <Button size={32} variant="primary" onClick={() => void submit()} disabled={busy || Boolean(reason)} aria-describedby={reason ? reasonId : undefined}>
              {from === 'link' ? (busy ? 'Starting…' : 'Retrieve') : from === 'files' ? (busy ? 'Importing…' : 'Import') : busy ? 'Creating…' : 'Create'}
            </Button>
          </>
        }
      >
        <form
          ref={formRef}
          {...dropProps}
          onKeyDown={onFormKeyDown}
          onPaste={startsFrom ? atts.onPaste : undefined}
          className="relative flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {dragging && (
            <div aria-hidden="true" className="absolute -inset-2 z-10 rounded-lg border-2 border-dashed border-accent bg-panel/90 flex items-center justify-center text-[13px] text-ink pointer-events-none">
              {imagesStartDesign ? 'Drop images to start a design from them, other files to import them' : 'Drop the files to add them'}
            </div>
          )}
          {importing && (
            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-semibold text-ink-2" aria-hidden="true">
                Import from
              </span>
              <SegmentedControl label="Import from" variant="inset" size={28} options={IMPORT_OPTIONS} value={from} onChange={switchTo} className="self-start" />
            </div>
          )}

          {from === 'link' && (
            <>
              <TextField
                ref={setFirst}
                label="Link"
                mono
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setError(null);
                  setFigmaOverride(false);
                }}
                onBlur={() => url && setUrlTouched(true)}
                placeholder="https://claude.ai/… or https://www.figma.com/design/…"
                error={linkCheck.shown ? <span role="alert">{linkCheck.shown}</span> : undefined}
                hint={
                  linkCheck.figma
                    ? "An agent reads the frame with the Figma connector of your Claude Code CLI and writes it as a design here, with the frame's screenshot and variables. You can follow it on the Agents screen."
                    : "An agent opens the link with your Claude Code CLI and copies its files here. You can follow it on the Agents screen; the artifact fills in when it's done."
                }
              />
              {linkCheck.figma && !linkCheck.error && (
                <FigmaConnectorNote
                  check={figma.check}
                  overridden={figmaOverride}
                  onRecheck={() => {
                    setFigmaOverride(false);
                    figma.recheck();
                  }}
                  onOverride={() => setFigmaOverride(true)}
                />
              )}
              <div className="grid grid-cols-2 phone:grid-cols-1 gap-3">
                <TextField label="Title (optional)" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder={linkCheck.figma ? "Uses the frame's name" : "Uses the artifact's own title"} />
                {linkCheck.figma ? (
                  <Select label="Kind" options={KIND_OPTIONS.filter((o) => o.value === 'design')} value="design" disabled onChange={() => undefined} />
                ) : (
                  <Select label="Kind" options={[{ value: '', label: 'Detect' }, ...LINK_KIND_OPTIONS]} value={kind} onChange={(e) => setKind(e.target.value as ArtifactKind | '')} />
                )}
              </div>
            </>
          )}

          {from === 'files' && (
            <>
              <div className="flex flex-col gap-2.5 rounded-lg border border-dashed border-line-3 px-3 py-3">
                <div className="flex items-center gap-2 flex-wrap">
                  {web && (
                    <>
                      <Button ref={setFirst} size={28} icon="file" disabled={busy || reading} onClick={() => deviceInput.current?.click()} className="phone:w-full">
                        Files from this device…
                      </Button>
                      <input
                        ref={deviceInput}
                        type="file"
                        multiple
                        hidden
                        aria-label="Files from this device"
                        onChange={(e) => {
                          const files = Array.from(e.target.files ?? []);
                          // The same file can be picked again after it was removed.
                          e.target.value = '';
                          void pickDevice(files);
                        }}
                      />
                    </>
                  )}
                  <Button ref={web ? undefined : setFirst} size={28} icon="file" onClick={() => void pick(false)} className={web ? 'phone:flex-1' : undefined}>
                    {web ? 'Files on the server…' : 'Choose files…'}
                  </Button>
                  <Button size={28} icon="folder" onClick={() => void pick(true)} className={web ? 'phone:flex-1' : undefined}>
                    {web ? 'Server folder…' : 'Choose a folder…'}
                  </Button>
                  {!web && <span className="text-[12px] text-ink-3">or drop files here</span>}
                </div>
                <span id={listId} className="text-[12px] text-ink-2" aria-live="polite">
                  {chosenSummary}
                </span>
                {chosenRows.length > 0 && (
                  <ul aria-labelledby={listId} className="m-0 p-0 list-none max-h-[132px] overflow-auto rounded-md border border-line-2 bg-chrome">
                    {chosenRows.map((r) => (
                      <li key={r.key} className="flex items-center gap-2 pl-2.5 pr-0.5 h-7 touch:h-11 border-b border-line-2 last:border-b-0">
                        <span className="flex-1 min-w-0 truncate font-mono text-[12px] text-ink-2" title={r.title}>
                          {r.name}
                        </span>
                        <IconButton icon="close" size={28} iconSize={13} aria-label={`Remove ${r.name}`} onClick={() => removeChosen(r.key)} />
                      </li>
                    ))}
                  </ul>
                )}
                {problems.map((p) => (
                  <ErrorLine key={p}>{p}</ErrorLine>
                ))}
              </div>
              {pages.length > 1 && (
                <Select label="Opens on" hint="The page the preview shows first." options={pages.map((p) => ({ value: p, label: p }))} value={opensOn} onChange={(e) => setEntry(e.target.value)} />
              )}
              <div className="grid grid-cols-2 phone:grid-cols-1 gap-3">
                <TextField label="Title (optional)" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="From the files" />
                <Select
                  label="Kind"
                  options={[{ value: '', label: detected ? `Detect (${KIND_LABEL[detected]})` : 'Detect' }, ...KIND_OPTIONS]}
                  value={kind}
                  onChange={(e) => setKind(e.target.value as ArtifactKind | '')}
                />
              </div>
              <TextField
                label="Came from (optional)"
                mono
                value={cameFrom}
                onChange={(e) => setCameFrom(e.target.value)}
                onBlur={() => cameFrom && setCameFromTouched(true)}
                placeholder="https://claude.ai/… or https://www.figma.com/design/…"
                error={cameFromCheck.shown ? <span role="alert">{cameFromCheck.shown}</span> : undefined}
                hint="The claude.ai or Figma link these files came from: Open in claude.ai (or Figma) and Update use it."
              />
            </>
          )}

          {from === 'blank' && (
            <>
              <TextField
                ref={setFirst}
                label={startsFrom ? 'Title (optional with a description or an image)' : 'Title'}
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={derivedTitle || 'Checkout flow'}
                required={!startsFrom}
              />
              <div className="flex flex-col gap-2">
                <span className="text-[12px] font-semibold text-ink-2" aria-hidden="true">
                  Kind
                </span>
                <SegmentedControl label="Kind" variant="inset" size={28} options={KIND_OPTIONS} value={blankKind} onChange={setBlankKind} className="self-start" />
              </div>
              {startsFrom && <StartFrom value={describe} onChange={setDescribe} atts={atts} disabled={busy} />}
              {startsFrom && <span className="text-[12px] text-ink-3 -mt-2">{modEnterLabel()} creates.</span>}
            </>
          )}

          {projectField}
          <LocationField
            value={projectId ? location : 'app-data'}
            onChange={(l) => {
              setLocation(l);
              setLocationPicked(true);
            }}
            hasProject={Boolean(projectId)}
          />
          {error && <ErrorLine>{error}</ErrorLine>}
          <ModeSwitch importing={importing} disabled={busy} onChange={changeMode} />
          <button type="submit" hidden />
        </form>
      </Dialog>
      {open && confirmDiscard && (
        <Dialog
          open
          onClose={() => setConfirmDiscard(false)}
          title="Discard this design brief?"
          description={discardDescription(describe, atts.items.length - sketches, sketches)}
          dismissOnScrim={false}
          footer={
            <>
              <Button size={32} onClick={() => setConfirmDiscard(false)}>
                Keep editing
              </Button>
              <Button size={32} variant="danger" onClick={close}>
                Discard
              </Button>
            </>
          }
        />
      )}
    </>
  );
}

/** What "Discard this design brief?" throws away, in a line. */
export function discardDescription(text: string, images: number, sketches: number): string {
  const parts = [
    ...(text.trim() ? ['the description'] : []),
    ...(images ? [images === 1 ? 'the image' : `the ${images} images`] : []),
    ...(sketches ? [sketches === 1 ? 'the sketch' : `the ${sketches} sketches`] : []),
  ];
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : (parts[0] ?? 'the brief');
  const plural = parts.length > 1 || images > 1 || sketches > 1;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} ${plural ? 'are' : 'is'} not kept, and can't be brought back.`;
}

/** Figma's remote MCP server, as Figma's own guide adds it to Claude Code. */
const FIGMA_MCP_ADD = 'claude mcp add --transport http figma https://mcp.figma.com/mcp';
const CLAUDE_CONNECTORS_URL = 'https://claude.ai/settings/connectors';
const CLAUDE_CODE_MCP_DOCS_URL = 'https://code.claude.com/docs/en/mcp';

const openUrl = (url: string) => void oide.invoke('shell.openExternal', { url }).catch((err: unknown) => toast(ipcErrorMessage(err), 'error'));

/**
 * The Figma connector check under a Figma link (ADR 0047): a status line while checking or once found;
 * nothing when the CLI could not tell; else what is wrong, the fix, Check again and Retrieve anyway.
 */
function FigmaConnectorNote({ check, overridden, onRecheck, onOverride }: { check: FigmaCheck; overridden: boolean; onRecheck: () => void; onOverride: () => void }) {
  if (check.state === 'checking')
    return (
      <span role="status" className="flex items-center gap-2 text-[12px] text-ink-3 -mt-2">
        <Spinner size={12} aria-hidden="true" /> Checking the Figma connector of your Claude Code CLI…
      </span>
    );
  if (check.state === 'connected')
    return (
      <span role="status" className="text-[12px] text-ink-3 -mt-2">
        Figma connector found{check.server ? <> (<span className="font-mono">{check.server}</span>)</> : null}.
      </span>
    );
  if (check.state !== 'missing' && check.state !== 'needs-auth' && check.state !== 'failed') return null;
  const server = check.server ? <span className="font-mono">{check.server}</span> : 'Figma';
  return (
    <div role={overridden ? undefined : 'alert'} className="flex flex-col gap-2 rounded-lg border border-line-3 bg-chrome px-3 py-2.5 text-[12px] leading-[1.5] text-ink-2">
      {check.state === 'missing' ? (
        <>
          <span className="text-warn font-semibold">Figma isn't connected to your Claude Code CLI, so an agent can't read the frame.</span>
          <span>
            Connect Figma in claude.ai › Settings › Connectors (Claude Code picks it up), or add Figma's MCP server in a terminal:{' '}
            <code className="font-mono text-ink break-all">{FIGMA_MCP_ADD}</code>, then run <code className="font-mono text-ink">/mcp</code> in Claude Code to sign in to Figma.
          </span>
        </>
      ) : check.state === 'needs-auth' ? (
        <>
          <span className="text-warn font-semibold">{server} is added to your Claude Code CLI but isn't signed in.</span>
          <span>
            Run <code className="font-mono text-ink">/mcp</code> in Claude Code, pick Figma and sign in, then check again.
          </span>
        </>
      ) : (
        <>
          <span className="text-warn font-semibold">{server} is added to your Claude Code CLI but didn't answer.</span>
          <span>
            If it's the Figma desktop app's server, open the app and turn on its MCP server; else check it with <code className="font-mono text-ink">/mcp</code> in Claude Code.
          </span>
        </>
      )}
      <div className="flex items-center gap-1 flex-wrap -ml-2.5">
        <Button variant="ghost" size={28} icon="refresh" onClick={onRecheck}>
          Check again
        </Button>
        {check.state === 'missing' && (
          <Button variant="ghost" size={28} icon="external-link" onClick={() => openUrl(CLAUDE_CONNECTORS_URL)}>
            claude.ai connectors
          </Button>
        )}
        <Button variant="ghost" size={28} icon="external-link" onClick={() => openUrl(CLAUDE_CODE_MCP_DOCS_URL)}>
          Claude Code MCP guide
        </Button>
        {!overridden && (
          <Button variant="ghost" size={28} onClick={onOverride} className="ml-auto">
            Retrieve anyway
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Start from (new designs): a description and images, both optional. Paste and drop work on the whole
 * dialog (the form's handlers); Add image and Sketch are the pills under the description.
 */
function StartFrom({ value, onChange, atts, disabled }: { value: string; onChange: (v: string) => void; atts: AttachmentsState; disabled: boolean }) {
  return (
    <fieldset className="m-0 p-0 border-0 flex flex-col gap-2 min-w-0">
      <legend className="text-[12px] font-semibold text-ink-2 mb-2">
        Start from <span className="font-normal text-ink-3">(optional)</span>
      </legend>
      <TextArea
        label="Describe it"
        rows={3}
        value={value}
        maxLength={10_000}
        placeholder="A pricing page: three plans side by side, a monthly / yearly switch, an FAQ below"
        hint="Paste or drop a screenshot, add an image or sketch the layout. With any of these, Create starts the design's agent with them; the images stay in the design, under references/."
        onChange={(e) => onChange(e.target.value)}
      />
      <AttachmentTray state={atts} />
      <div className="flex items-center gap-2 flex-wrap">
        <AttachFileButton state={atts} variant="pill" label="Add image" disabled={disabled} />
        <SketchButton state={atts} surface="new_artifact" variant="pill" disabled={disabled} />
      </div>
    </fieldset>
  );
}

/**
 * The secondary path, at the bottom of the form: import from the create form, and the way back
 * from an import. Quiet ghost buttons, so creating stays the obvious choice.
 */
function ModeSwitch({ importing, disabled, onChange }: { importing: boolean; disabled: boolean; onChange: (f: StartFrom) => void }) {
  return (
    <div className="flex items-center gap-1 flex-wrap border-t border-line-2 pt-3">
      {importing ? (
        <Button variant="ghost" size={28} icon="chevron-left" disabled={disabled} onClick={() => onChange('blank')} className="-ml-2.5">
          Create a new one instead
        </Button>
      ) : (
        <>
          <span className="text-[12px] text-ink-3 mr-1">Already have one? Import it from</span>
          <Button variant="ghost" size={28} icon="link" disabled={disabled} onClick={() => onChange('link')}>
            A claude.ai or Figma link
          </Button>
          <Button variant="ghost" size={28} icon="file" disabled={disabled} onClick={() => onChange('files')}>
            Files
          </Button>
        </>
      )}
    </div>
  );
}

export interface RenameDialogProps {
  open: boolean;
  meta: ArtifactMeta;
  onClose: () => void;
  onRenamed: (meta: ArtifactMeta) => void;
}

/** Rename: a new title only; the folder, id and versions stay the same. */
export function RenameDialog({ open, meta, onClose, onRenamed }: RenameDialogProps) {
  const [title, setTitle] = useState(meta.title);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTitle(meta.title);
    setError(null);
    const t = setTimeout(() => inputRef.current?.select(), 0);
    return () => clearTimeout(t);
  }, [open, meta.title]);

  // Esc, the scrim and Cancel wait for a rename in flight, so its error is not lost.
  const close = () => {
    if (!busy) onClose();
  };

  const submit = async () => {
    if (busy) return;
    const v = validateTitle(title);
    if ('error' in v) {
      setError(v.error);
      inputRef.current?.focus();
      return;
    }
    if (v.title === meta.title) return onClose();
    setBusy(true);
    setError(null);
    try {
      onRenamed(await oide.invoke('artifacts.rename', { id: meta.id, title: v.title }));
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      dismissOnScrim={!busy}
      title={`Rename ${meta.title}`}
      description="Agents keep finding it: only the title changes, not its folder or history."
      initialFocus={inputRef}
      footer={
        <>
          <Button size={32} onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button size={32} variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? 'Renaming…' : 'Rename'}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <TextField ref={inputRef} label="Title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} error={error ?? undefined} required />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

export interface DeleteDialogProps {
  open: boolean;
  meta: ArtifactMeta;
  onClose: () => void;
  onDeleted: (id: string) => void;
}

/** Delete confirm. Repo artifacts are removed from the working tree (git still has committed copies). */
export function DeleteDialog({ open, meta, onClose, onDeleted }: DeleteDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  // Esc, the scrim and Cancel wait for a delete in flight, so its error is not lost.
  const close = () => {
    if (!busy) onClose();
  };

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await oide.invoke('artifacts.delete', { id: meta.id });
      onDeleted(meta.id);
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      dismissOnScrim={!busy}
      title={`Delete ${meta.title}?`}
      description={
        meta.version === 0
          ? "It has no files yet. This can't be undone."
          : meta.location === 'repo'
            ? `This deletes its folder in .oide/artifacts/ and all ${meta.version} ${meta.version === 1 ? 'version' : 'versions'}. Copies you committed stay in git history.`
            : `This deletes it from oIDE on this computer, with all ${meta.version} ${meta.version === 1 ? 'version' : 'versions'}. It can't be undone.`
      }
      footer={
        <>
          <Button size={32} onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button size={32} variant="danger" onClick={() => void remove()} disabled={busy}>
            {busy ? 'Deleting…' : 'Delete'}
          </Button>
        </>
      }
    >
      {error && <ErrorLine>{error}</ErrorLine>}
    </Dialog>
  );
}

export interface MoveArtifactDialogProps {
  open: boolean;
  meta: ArtifactMeta;
  projects: Project[];
  onClose: () => void;
  /** Moved: the new meta and where it went. */
  onMoved: (meta: ArtifactMeta, to: MoveTarget) => void;
}

/**
 * More actions › Move to repository… / Move to Personal… (`artifacts.move`): the id, every version and
 * every board card that links it stay. To the repository it needs a project: the artifact's own, else
 * the one picked here. A refusal from main (busy, design rules) shows inline and the dialog stays open.
 */
export function MoveArtifactDialog({ open, meta, projects, onClose, onMoved }: MoveArtifactDialogProps) {
  const to = moveTarget(meta);
  /** A Personal artifact with no project picks the one whose repository it moves into. */
  const pick = to === 'repo' && !meta.projectId;
  const [projectId, setProjectId] = useState(meta.projectId ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reasonId = useId();

  useEffect(() => {
    if (!open) return;
    setError(null);
    setProjectId(meta.projectId ?? '');
  }, [open, meta.projectId]);

  // Esc, the scrim and Cancel wait for a move in flight, so its error is not lost.
  const close = () => {
    if (!busy) onClose();
  };

  const reason = to === 'repo' && !projectId ? 'Pick the project whose repository it moves into.' : undefined;
  const projectLabel = projects.find((p) => p.id === projectId)?.name ?? 'the project';
  const folder = `.oide/artifacts/${meta.slug}/`;
  const versions = `${meta.version} ${meta.version === 1 ? 'version' : 'versions'}`;

  const move = async () => {
    if (busy || reason) return;
    setBusy(true);
    setError(null);
    try {
      onMoved(await oide.invoke('artifacts.move', { id: meta.id, location: to, ...(pick ? { projectId } : {}) }), to);
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const path = <code className="font-mono text-[12px] text-ink break-all">{folder}</code>;
  return (
    <Dialog
      open={open}
      onClose={close}
      dismissOnScrim={!busy}
      title={to === 'repo' ? `Move ${meta.title} to the repository?` : `Move ${meta.title} to Personal?`}
      description={
        to === 'repo'
          ? `It is shared with your team once you commit it. All ${versions} move with it; its history and the board cards that link it stay.`
          : `It is then kept in oIDE on this computer only. All ${versions} move with it; its history and the board cards that link it stay.`
      }
      footer={
        <>
          {reason && (
            <span id={reasonId} className="mr-auto self-center text-[12px] text-ink-3 leading-[1.45] min-w-0">
              {reason}
            </span>
          )}
          <Button size={32} onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button size={32} variant="primary" onClick={() => void move()} disabled={busy || Boolean(reason)} aria-describedby={reason ? reasonId : undefined}>
            {busy ? 'Moving…' : 'Move'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[12.5px] text-ink-2 leading-[1.5]">
        {pick && (
          <Select
            label="Project"
            hint="It moves into this project's repository."
            options={[
              ...(projectId ? [] : [{ value: '', label: projects.length ? 'Choose a project' : 'No projects yet', disabled: true }]),
              ...projects.map((p) => ({ value: p.id, label: p.name })),
            ]}
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            disabled={busy}
          />
        )}
        {to === 'repo' ? (
          <p className="m-0">
            It moves to {path} in {projectLabel}.
          </p>
        ) : (
          <p className="m-0">
            It leaves {path} in {projectLabel}. The folder's removal shows in Source Control until you commit it; copies already committed stay in git
            history.
          </p>
        )}
        {error && <ErrorLine>{error}</ErrorLine>}
      </div>
    </Dialog>
  );
}

/** Move to folder…'s id for "Artifacts (root)" (no folder has an empty id). */
const ROOT = '';

export interface MoveToFolderDialogProps {
  open: boolean;
  /** What moves, for the title ("Move Checkout to a folder"). */
  name: string;
  folders: readonly ArtifactFolder[];
  /**
   * The folder it sits in now (undefined: the root): disabled, it is already there. `null`: several things from
   * different folders (a search's selection), so none is disabled for that.
   */
  current: string | null | undefined;
  /** A folder being moved (or several): each and every folder below it are disabled. */
  moving?: string | readonly string[];
  onClose: () => void;
  /** Move it there (`null`: the root). A rejection is shown in the dialog, which stays open. */
  onMove: (folderId: string | null) => Promise<void>;
  /** New folder: made in `parentId` (the root when undefined); the dialog then picks it. */
  onCreateFolder: (name: string, parentId: string | undefined) => Promise<ArtifactFolder>;
}

/**
 * Move to folder… (an artifact's or a folder's right-click menu): a searchable tree of every folder under
 * "Artifacts (root)", with New folder. Where it is now is disabled, and so are a moving folder and its descendants.
 * Arrow keys pick, Enter moves, Esc closes.
 */
export function MoveToFolderDialog({ open, name, folders, current, moving, onClose, onMove, onCreateFolder }: MoveToFolderDialogProps) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string | undefined>(undefined);
  /** Folders made here that the screen has not handed back yet. */
  const [made, setMade] = useState<ArtifactFolder[]>([]);
  const [naming, setNaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const reasonId = useId();

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setPicked(undefined);
    setMade([]);
    setNaming(null);
    setError(null);
  }, [open]);

  const all = useMemo(() => [...folders, ...made.filter((m) => !folders.some((f) => f.id === m.id))], [folders, made]);
  const blocked = useMemo(() => {
    const out = new Set<string>();
    for (const m of typeof moving === 'string' ? [moving] : (moving ?? [])) for (const id of subtreeOf(all, m)) out.add(id);
    if (current !== null) out.add(current ?? ROOT);
    return out;
  }, [all, moving, current]);
  const rows = useMemo(() => [{ id: ROOT, name: 'Artifacts (root)', depth: 0 }, ...folderTree(all, query).map((r) => ({ id: r.folder.id, name: r.folder.name, depth: r.depth + 1 }))], [all, query]);
  const enabled = rows.filter((r) => !blocked.has(r.id));
  const target = picked !== undefined && enabled.some((r) => r.id === picked) ? picked : undefined;

  // Esc, the scrim and Cancel wait for a move in flight, so its error is not lost.
  const close = () => {
    if (!busy) onClose();
  };

  const filter = (q: string) => {
    setQuery(q);
    // A search picks its first match, so Enter moves there.
    const first = q.trim() ? folderTree(all, q).find((r) => !blocked.has(r.folder.id) && r.folder.name.toLowerCase().includes(q.trim().toLowerCase())) : undefined;
    setPicked(first?.folder.id);
  };

  const step = (dir: 1 | -1) => {
    if (!enabled.length) return;
    const i = enabled.findIndex((r) => r.id === target);
    const n = i < 0 ? (dir === 1 ? 0 : enabled.length - 1) : (i + dir + enabled.length) % enabled.length;
    setPicked(enabled[n]!.id);
  };

  const move = async (to = target) => {
    if (busy || to === undefined) return;
    setBusy(true);
    setError(null);
    try {
      await onMove(to === ROOT ? null : to);
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const startNaming = () => {
    setNaming('New folder');
    setError(null);
    setTimeout(() => nameRef.current?.select(), 0);
  };
  const create = async () => {
    const n = (naming ?? '').trim();
    if (!n || busy) return;
    setBusy(true);
    setError(null);
    try {
      const f = await onCreateFolder(n, target && target !== ROOT ? target : undefined);
      setMade((m) => [...m, f]);
      setNaming(null);
      setQuery('');
      setPicked(f.id);
      searchRef.current?.focus();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      step(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void move();
    }
  };

  const reason = target === undefined ? 'Pick a folder.' : undefined;
  const parentName = target && target !== ROOT ? all.find((f) => f.id === target)?.name : undefined;
  return (
    <Dialog
      open={open}
      onClose={close}
      dismissOnScrim={!busy}
      title={`Move ${name} to a folder`}
      initialFocus={searchRef}
      footer={
        <>
          {reason && (
            <span id={reasonId} className="mr-auto self-center text-[12px] text-ink-3">
              {reason}
            </span>
          )}
          <Button size={32} onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button size={32} variant="primary" onClick={() => void move()} disabled={busy || Boolean(reason)} aria-describedby={reason ? reasonId : undefined}>
            {busy ? 'Moving…' : 'Move'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <label className="flex-1 min-w-0 flex items-center gap-1.5 h-8 touch:h-11 px-2.5 rounded-md border border-line-3 bg-ground text-ink-3 focus-within:border-accent">
            <Icon name="search" size={14} />
            <span className="sr-only">Search folders</span>
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => filter(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Search folders"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={target !== undefined ? `${listId}-${target || 'root'}` : undefined}
              className="flex-1 min-w-0 touch:h-11 touch:-my-px bg-transparent border-0 outline-none text-ink text-[12.5px] placeholder:text-ink-3"
            />
          </label>
          <Button size={32} icon="folder-plus" onClick={startNaming} disabled={busy || naming !== null}>
            New folder
          </Button>
        </div>
        {naming !== null && (
          <div className="flex items-center gap-2">
            <input
              ref={nameRef}
              aria-label={parentName ? `New folder name, in ${parentName}` : 'New folder name'}
              value={naming}
              maxLength={ARTIFACT_FOLDER_LIMITS.name}
              onChange={(e) => setNaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  void create();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setNaming(null);
                  searchRef.current?.focus();
                }
              }}
              className="flex-1 min-w-0 h-8 touch:h-11 px-2.5 rounded-md border border-line-3 bg-ground text-ink text-[12.5px] outline-none focus:border-accent"
            />
            <Button size={32} onClick={() => void create()} disabled={busy || !naming.trim()}>
              Create
            </Button>
          </div>
        )}
        <ul
          id={listId}
          role="listbox"
          aria-label="Folders"
          tabIndex={-1}
          onKeyDown={onKeyDown}
          className="m-0 p-1 list-none max-h-[280px] overflow-auto rounded-md border border-line-2 bg-ground"
        >
          {rows.map((r) => {
            const off = blocked.has(r.id);
            const on = r.id === target;
            return (
              <li
                key={r.id || 'root'}
                id={`${listId}-${r.id || 'root'}`}
                role="option"
                aria-selected={on}
                aria-disabled={off || undefined}
                title={off ? (r.id === (current ?? ROOT) ? 'It is already here.' : "A folder can't go inside itself.") : undefined}
                onClick={() => !off && setPicked(r.id)}
                onDoubleClick={() => {
                  if (off) return;
                  setPicked(r.id);
                  void move(r.id);
                }}
                style={{ paddingLeft: 8 + r.depth * 16 }}
                className={cn(
                  'flex items-center gap-2 h-7 touch:h-11 pr-2 rounded-md text-[12.5px]',
                  off ? 'text-ink-4 cursor-default' : 'text-ink cursor-pointer hover:bg-raised',
                  on && 'bg-selected',
                )}
              >
                <Icon name="folder" size={14} className="text-ink-3 shrink-0" />
                <span className="truncate">{r.name}</span>
              </li>
            );
          })}
          {rows.length === 1 && query.trim() && <li className="px-2 py-1.5 text-[12px] text-ink-3">No folder matches.</li>}
        </ul>
        {error && <ErrorLine>{error}</ErrorLine>}
      </div>
    </Dialog>
  );
}

export type FolderDeleteResult = CommandOutput<'artifacts.folderDelete'>;

export interface DeleteFolderDialogProps {
  open: boolean;
  folder: ArtifactFolder;
  onClose: () => void;
  /** Main answered: what went and what failed (the screen clears drafts, leaves a deleted folder and toasts). */
  onDeleted: (result: FolderDeleteResult) => void;
}

/**
 * Delete folder… (ADR 0053 amendment 2026-12-15): deletes the folder, its subfolders and every artifact in them, in
 * every project. It asks main first what that is (`artifacts.folderContents`, the whole subtree, not only what the
 * filters show): the counts, up to 10 titles, the repo artifacts whose removal waits in Source Control, and the busy
 * artifacts, which keep the button disabled (main refuses too, deleting nothing).
 */
export function DeleteFolderDialog({ open, folder, onClose, onDeleted }: DeleteFolderDialogProps) {
  const [contents, setContents] = useState<ArtifactFolderContents | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setError(null);
    oide
      .invoke('artifacts.folderContents', { id: folder.id })
      .then((c) => live && setContents(c))
      .catch((err: unknown) => live && setError(ipcErrorMessage(err)));
    return () => {
      live = false;
    };
  }, [open, folder.id, asked]);

  const close = () => {
    if (!busy) onClose();
  };

  const remove = async () => {
    if (busy || !contents) return;
    setBusy(true);
    setError(null);
    try {
      onDeleted(await oide.invoke('artifacts.folderDelete', { id: folder.id }));
    } catch (err) {
      setError(ipcErrorMessage(err));
      // Something became busy since: show what main sees now.
      setAsked((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  const c = contents;
  const blocked = (c?.busy.length ?? 0) > 0;
  const more = c ? c.artifacts - c.titles.length : 0;
  const text = c ? folderDeleteText(c.artifacts, c.folders) : 'Counting what is in it…';
  const repo = c ? repoRemovalNote(c.repoArtifacts) : undefined;
  return (
    <Dialog
      open={open}
      onClose={close}
      dismissOnScrim={!busy}
      title={`Delete ${folder.name}?`}
      {...(text ? { description: text } : {})}
      footer={
        <>
          <Button size={32} onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button size={32} variant="danger" onClick={() => void remove()} disabled={busy || !c || blocked}>
            {busy ? 'Deleting…' : folderDeleteLabel(c?.artifacts ?? 0)}
          </Button>
        </>
      }
    >
      {c && c.titles.length > 0 && (
        <ul aria-label="To delete" className="m-0 p-0 list-none flex flex-col gap-1 text-[12.5px] text-ink-2">
          {c.titles.map((t, i) => (
            <li key={i} className="flex items-center gap-2 min-w-0">
              <Icon name="artifacts" size={14} className="text-ink-3 shrink-0" />
              <span className="truncate">{t}</span>
            </li>
          ))}
          {more > 0 && <li className="text-ink-3">and {more} more</li>}
        </ul>
      )}
      {repo && <p className="m-0 mt-2 text-[12.5px] text-ink-2">{repo}</p>}
      {blocked && c && (
        <div className="mt-2">
          <p className="m-0 text-[12.5px] text-ink-2">Nothing can be deleted while these are busy:</p>
          <ul aria-label="Busy" className="m-0 mt-1 p-0 list-none flex flex-col gap-1 text-[12.5px]">
            {c.busy.map((b) => (
              <li key={b.id} className="min-w-0 truncate">
                <span className="text-ink">{b.title}</span>
                <span className="text-ink-3">: {b.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <ErrorLine>{error}</ErrorLine>}
    </Dialog>
  );
}

export interface BulkDeleteDialogProps {
  open: boolean;
  /**
   * What is selected, in the grid's order: artifacts by title, folders by name (`key` is `f:<folder id>`). `busy`: an
   * artifact an agent works on (skipped); `repo`: an artifact in a project's repository.
   */
  items: Array<{ key: string; name: string; folder: boolean; busy: boolean; repo?: boolean }>;
  onClose: () => void;
  /** Delete them; resolves once done (the screen toasts what was deleted and skipped). */
  onDelete: () => Promise<void>;
}

/**
 * Delete… for several selected items (screen-artifacts.md › Folders › Selecting several): names the first ten, then
 * "and N more". Artifacts are deleted one by one (`artifacts.delete`), skipping any an agent is working on; a folder
 * goes with everything in it, as from its own menu (ADR 0053 amendment 2026-12-15), so the totals count what the
 * selected folders hold (`artifacts.folderContents`), in every project. A folder holding a busy artifact is skipped.
 */
export function BulkDeleteDialog({ open, items, onClose, onDelete }: BulkDeleteDialogProps) {
  const [busy, setBusy] = useState(false);
  const folderIds = useMemo(() => items.filter((i) => i.folder).map((i) => i.key.slice(2)), [items]);
  const [inside, setInside] = useState<Record<string, ArtifactFolderContents> | null>(folderIds.length ? null : {});
  const [error, setError] = useState<string | null>(null);
  const idsKey = folderIds.join(',');
  useEffect(() => {
    if (!open || !folderIds.length) return;
    let live = true;
    Promise.all(folderIds.map((id) => oide.invoke('artifacts.folderContents', { id }).then((c) => [id, c] as const)))
      .then((all) => live && setInside(Object.fromEntries(all)))
      .catch((err: unknown) => live && setError(ipcErrorMessage(err)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the ids, not the array's identity
  }, [open, idsKey]);
  const close = () => {
    if (!busy) onClose();
  };
  const remove = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onDelete();
    } finally {
      setBusy(false);
    }
  };
  const contentsOf = (i: { key: string; folder: boolean }) => (i.folder ? inside?.[i.key.slice(2)] : undefined);
  /** A folder that holds a busy artifact: main refuses it, so it is skipped. */
  const blocked = (i: { key: string; folder: boolean; busy: boolean }) => i.busy || (contentsOf(i)?.busy.length ?? 0) > 0;
  const { shown, more } = firstNames(items);
  const going = items.filter((i) => !blocked(i));
  const total = going.reduce(
    (t, i) => {
      const c = contentsOf(i);
      return c ? { artifacts: t.artifacts + c.artifacts, folders: t.folders + c.folders, repo: t.repo + c.repoArtifacts } : { ...t, repo: t.repo + (i.repo ? 1 : 0) };
    },
    { artifacts: 0, folders: 0, repo: 0 },
  );
  const inFolders = total.artifacts || total.folders ? ` This also deletes ${contentsPhrase(total.artifacts, total.folders)} in the selected folders${total.artifacts ? ', in every project' : ''}.` : '';
  const repo = repoRemovalNote(total.repo);
  const skippedWhy = (i: (typeof items)[number]) => {
    if (i.busy) return 'skipped: an agent is working on it';
    const b = contentsOf(i)?.busy ?? [];
    return b.length ? `skipped: ${b.length === 1 ? `${b[0]!.title} in it is busy` : `${b.length} artifacts in it are busy`}` : undefined;
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      dismissOnScrim={!busy}
      title={`Delete ${items.length} ${items.length === 1 ? 'item' : 'items'}?`}
      description={`Artifacts are deleted with all their versions.${inFolders} This cannot be undone.`}
      footer={
        <>
          <Button size={32} onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button size={32} variant="danger" onClick={() => void remove()} disabled={busy || inside === null || going.length === 0}>
            {busy ? 'Deleting…' : 'Delete'}
          </Button>
        </>
      }
    >
      <ul aria-label="To delete" className="m-0 p-0 list-none flex flex-col gap-1 text-[12.5px] text-ink-2">
        {shown.map((i) => {
          const why = skippedWhy(i);
          return (
            <li key={i.key} className="flex items-center gap-2 min-w-0">
              <Icon name={i.folder ? 'folder' : 'artifacts'} size={14} className="text-ink-3 shrink-0" />
              <span className="truncate">{i.name}</span>
              {why && <span className="shrink-0 text-[11.5px] text-ink-3">{why}</span>}
            </li>
          );
        })}
        {more > 0 && <li className="text-ink-3">and {more} more</li>}
      </ul>
      {repo && <p className="m-0 mt-2 text-[12.5px] text-ink-2">{repo}</p>}
      {error && <ErrorLine>{error}</ErrorLine>}
    </Dialog>
  );
}
