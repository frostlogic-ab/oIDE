/**
 * New artifact (one dialog; it ends with the new artifact selected) and the Rename and Delete confirms.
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
 *   `artifacts.writeFiles` right after. Files dropped on the dialog (or the grid) open the import.
 * The primary button stays disabled until the choice can go, with the reason beside it as its
 * `aria-describedby`.
 *
 * Creating a design can start from something (Start from): screenshots pasted, dropped or added (Add
 * image), a Sketch, and a description (Describe it). With any of them, Create makes the design and
 * starts its agent with them (`artifacts.startAgent`, startDesign.ts); the screen then opens it on the
 * Agent panel. Start from takes images only: while Design is chosen, a drop of images attaches there, and a
 * drop with any other file opens the Files import as before.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { classifyDesignLink, type AgentSummary, type ArtifactKind, type ArtifactMeta, type Project } from '@oide/protocol';
import { Button, Dialog, IconButton, SegmentedControl, Select, TextArea, TextField } from '@oide/ui';
import { AttachFileButton, AttachmentTray, SketchButton, useAttachments, type AttachmentsState } from '../../components/Attachments';
import { isImageType } from '../../lib/attachments';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { toast } from '../../stores/ui';
import { useFileDrop, type DropResult, type DroppedFiles, type DroppedImage } from './drop';
import { KIND_LABEL, baseName, entryCandidates, hasReference, kindFromFiles, referenceBrief, referenceFrom, validateTitle, type DesignReference } from './model';
import { startDesign } from './startDesign';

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

/** "Where it lives": repo (.oide/artifacts, shared through git) or personal (app data). */
function LocationField({ value, onChange, hasProject }: { value: Location; onChange: (l: Location) => void; hasProject: boolean }) {
  const name = useId();
  const opts: Array<{ v: Location; label: string; desc: string; disabled?: boolean }> = [
    { v: 'repo', label: "In the project's repo", desc: 'Saved in .oide/artifacts/ and shared with your team through git.', disabled: !hasProject },
    { v: 'app-data', label: 'Personal', desc: 'Kept in oIDE on this computer only.' },
  ];
  return (
    <fieldset className="m-0 p-0 border-0 flex flex-col gap-2">
      <legend className="text-[12px] font-semibold text-ink-2 mb-2">Where it lives</legend>
      {opts.map((o) => (
        <label key={o.v} className={`flex items-start gap-2 text-[13px] ${o.disabled ? 'opacity-50' : 'cursor-pointer'}`}>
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
  folder: string | null;
}
const NOTHING: Chosen = { files: [], images: [], folder: null };

function withFiles(c: Chosen, files: Chosen['files'], images: DroppedImage[] = []): Chosen {
  const paths = new Set(c.files.map((f) => f.path));
  const names = new Set(c.images.map((i) => i.name));
  const newFiles = files.filter((f) => !paths.has(f.path) && Boolean(paths.add(f.path)));
  const newImages = images.filter((i) => !names.has(i.name) && Boolean(names.add(i.name)));
  return { folder: null, files: [...c.files, ...newFiles], images: [...c.images, ...newImages] };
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

export interface NewArtifactDialogProps {
  open: boolean;
  onClose: () => void;
  projects: Project[];
  defaultProjectId?: string;
  /**
   * The new artifact. `agent` is set when it started from a reference (Start from): the design's agent,
   * or `null` when it could not start (a toast said why). Either way the screen opens it on the Agent panel.
   */
  onCreated: (meta: ArtifactMeta, agent?: AgentSummary | null) => void;
  /** Files dropped on the Artifacts grid: the dialog opens on Files with them chosen. */
  initialDrop?: DroppedFiles | null;
}

export function NewArtifactDialog({ open, onClose, projects, defaultProjectId, onCreated, initialDrop }: NewArtifactDialogProps) {
  const [from, setFrom] = useState<StartFrom>('blank');
  const [url, setUrl] = useState('');
  const [urlTouched, setUrlTouched] = useState(false);
  const [cameFrom, setCameFrom] = useState('');
  const [cameFromTouched, setCameFromTouched] = useState(false);
  const [title, setTitle] = useState('');
  /** Link and Files: '' detects the kind. */
  const [kind, setKind] = useState<ArtifactKind | ''>('');
  const [blankKind, setBlankKind] = useState<ArtifactKind>('doc');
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
  /** The first field of the current choice (one stable ref, so switching choices doesn't move focus). */
  const firstField = useRef<HTMLElement | null>(null);
  /** Set when the user moves between creating and importing: the button they pressed goes away. */
  const focusFirst = useRef(false);
  const reasonId = useId();
  const listId = useId();

  const linkCheck = useLinkCheck(url, urlTouched);
  const cameFromCheck = useLinkCheck(cameFrom, cameFromTouched);

  // Start each use from the current scope (the dialog stays mounted between uses), on creating a
  // new artifact: importing is the exception. A layout effect, so a drop opens straight on the
  // Files import instead of flashing the create form first.
  useLayoutEffect(() => {
    if (!open) return;
    const p = defaultProjectId ?? '';
    const start: StartFrom = initialDrop ? 'files' : 'blank';
    setFrom(start);
    setProjectId(p);
    setLocationPicked(false);
    setLocation(defaultLocation(start, p));
    if (initialDrop) {
      setChosen((c) => withFiles(c, initialDrop.files, initialDrop.images));
      setProblems(initialDrop.problems);
    }
  }, [open, defaultProjectId, initialDrop]);

  useEffect(() => {
    if (!focusFirst.current) return;
    focusFirst.current = false;
    firstField.current?.focus();
  }, [from]);

  const reset = () => {
    setUrl('');
    setUrlTouched(false);
    setCameFrom('');
    setCameFromTouched(false);
    setTitle('');
    setKind('');
    setBlankKind('doc');
    setChosen(NOTHING);
    setProblems([]);
    setEntry('');
    setError(null);
    setDescribe('');
    atts.clear();
  };
  const close = () => {
    reset();
    onClose();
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
    !title &&
    !kind &&
    blankKind === 'doc' &&
    !chosen.folder &&
    !chosen.files.length &&
    !chosen.images.length &&
    !locationPicked &&
    !describe &&
    !atts.items.length &&
    projectId === (defaultProjectId ?? '');

  /** Start from shows for a new design; what is in it goes to the design's agent. */
  const startsFrom = from === 'blank' && blankKind === 'design';
  const sketches = atts.items.filter((i) => i.key in atts.sketches).length;
  const reference: DesignReference = { text: describe, images: atts.items.length - sketches, sketches };
  const withAgent = startsFrom && hasReference(reference);

  const names = useMemo(() => [...chosen.files.map((f) => f.name), ...chosen.images.map((i) => i.name)], [chosen]);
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
            : undefined
      : from === 'files'
        ? !chosen.files.length && !chosen.folder
          ? chosen.images.length
            ? "Add a page or another file too, or use Choose files… for images: a drop doesn't give oIDE an image's file path."
            : 'Choose or drop files first.'
          : cameFromCheck.error
            ? 'Fix the link it came from, or clear it.'
            : undefined
        : !title.trim()
          ? 'Give it a title first.'
          : withAgent && !projectId
            ? projects.length
              ? "Choose a project: the design's agent runs in one."
              : "Add a project first: the design's agent runs in one."
            : startsFrom && atts.busy
              ? 'Attaching…'
              : undefined;

  const addDrop = (r: DropResult) => {
    setError(null);
    switchTo('files');
    if ('error' in r) return setProblems([r.error]);
    setChosen((c) => withFiles(c, r.files, r.images));
    setProblems(r.problems);
  };
  const fileDrop = useFileDrop(addDrop, busy);
  const dragging = fileDrop.dragging;
  // A new design takes dropped images for Start from; a drop with any other file opens the Files import.
  const dropProps = {
    ...fileDrop.dropProps,
    onDrop: (e: DragEvent<HTMLElement>) => {
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (startsFrom && !busy && files.length > 0 && files.every((f) => isImageType(f.type))) {
        e.preventDefault();
        e.stopPropagation();
        fileDrop.cancel();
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

  const removeChosen = (key: string) =>
    setChosen((c) => (key === c.folder ? NOTHING : { ...c, files: c.files.filter((f) => f.path !== key), images: c.images.filter((i) => `image:${i.name}` !== key) }));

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
        toast(`Retrieving ${meta.title} with an agent. You can follow it on the Wall.`, 'info');
      } else if (from === 'files') {
        meta = await oide.invoke('artifacts.importFiles', {
          filePaths: chosen.files.map((f) => f.path),
          ...(chosen.folder ? { folderPath: chosen.folder } : {}),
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
          title: title.trim(),
          projectId,
          location: location_,
          from: referenceFrom(reference),
          text: referenceBrief(reference),
          attachments: atts.attachments,
        });
        if (started.error) toast(`Created ${started.meta.title}, but its agent couldn't start: ${started.error}`, 'error');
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

  return (
    <Dialog
      open={open}
      onClose={close}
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
          <Button size={32} onClick={close}>
            Cancel
          </Button>
          <Button size={32} variant="primary" onClick={() => void submit()} disabled={busy || Boolean(reason)} aria-describedby={reason ? reasonId : undefined}>
            {from === 'link' ? (busy ? 'Starting…' : 'Retrieve') : from === 'files' ? (busy ? 'Importing…' : 'Import') : busy ? 'Creating…' : 'Create'}
          </Button>
        </>
      }
    >
      <form
        {...dropProps}
        onPaste={startsFrom ? atts.onPaste : undefined}
        className="relative flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {dragging && (
          <div aria-hidden="true" className="absolute -inset-2 z-10 rounded-lg border-2 border-dashed border-accent bg-panel/90 flex items-center justify-center text-[13px] text-ink pointer-events-none">
            {startsFrom ? 'Drop images to start the design from them, other files to import them' : 'Drop the files to add them'}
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
              }}
              onBlur={() => url && setUrlTouched(true)}
              placeholder="https://claude.ai/… or https://www.figma.com/design/…"
              error={linkCheck.shown ? <span role="alert">{linkCheck.shown}</span> : undefined}
              hint={
                linkCheck.figma
                  ? "An agent reads the frame with the Figma connector of your Claude Code CLI and writes it as a design here, with the frame's screenshot and variables. You can follow it on the Wall."
                  : "An agent opens the link with your Claude Code CLI and copies its files here. You can follow it on the Wall; the artifact fills in when it's done."
              }
            />
            <div className="grid grid-cols-2 gap-3">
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
                <Button ref={setFirst} size={28} icon="file" onClick={() => void pick(false)}>
                  Choose files…
                </Button>
                <Button size={28} icon="folder" onClick={() => void pick(true)}>
                  Choose a folder…
                </Button>
                <span className="text-[12px] text-ink-3">or drop files here</span>
              </div>
              <span id={listId} className="text-[12px] text-ink-2" aria-live="polite">
                {chosenSummary}
              </span>
              {chosenRows.length > 0 && (
                <ul aria-labelledby={listId} className="m-0 p-0 list-none max-h-[132px] overflow-auto rounded-md border border-line-2 bg-chrome">
                  {chosenRows.map((r) => (
                    <li key={r.key} className="flex items-center gap-2 pl-2.5 pr-0.5 h-7 border-b border-line-2 last:border-b-0">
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
            <div className="grid grid-cols-2 gap-3">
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
            <TextField ref={setFirst} label="Title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="Checkout flow" required />
            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-semibold text-ink-2" aria-hidden="true">
                Kind
              </span>
              <SegmentedControl label="Kind" variant="inset" size={28} options={KIND_OPTIONS} value={blankKind} onChange={setBlankKind} className="self-start" />
            </div>
            {startsFrom && <StartFrom value={describe} onChange={setDescribe} atts={atts} disabled={busy} />}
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
        hint="Paste or drop a screenshot, add an image or sketch the layout. With any of these, Create starts the design's agent with them."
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
