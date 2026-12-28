/**
 * Review changes (docs/wiki/raw/design/Review.dc.html), reached from Source control and the Wall
 * tiles with `{ agentId }`. Changed files with Viewed state, a custom unified diff with inline
 * comments (or Monaco's diff editor for Split), and the summary/decision panel.
 * Keys: J / K next / previous file, ] / [ next / previous hunk. On a phone the three are parts seen one at a time
 * (PartSwitch), all mounted, so each keeps its place. Wiki: screen-review.md.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ArchiveReason, FileDiff } from '@oide/protocol';
import { Button, Dialog, EmptyState, IconButton, Spinner, isPhone, isTouch, useContextMenu, type ContextMenuEntry } from '@oide/ui';
import { HeaderSlot } from '../../components/frame/HeaderSlot';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { trackContextMenuOpened } from '../../lib/telemetry';
import { joinPath } from '../Files/filesStore';
import { copyText, revealLabel } from '../Files/TreeActions';
import { keymap } from '../../lib/keymap';
import { useKeymapScope } from '../../lib/useKeymap';
import { useAgent } from '../../stores/agents';
import { useArchive } from '../../stores/archive';
import { projectName, useProjects } from '../../stores/projects';
import { navigate, useRouter } from '../../stores/router';
import { toast } from '../../stores/ui';
import { findWorktree, useGit, useGitData, useProjectGit } from '../SourceControl/gitStore';
import { MINUS } from '../SourceControl/model';
import { listName } from './diff';
import { SummaryPanel } from './SummaryPanel';
import { PartSwitch, StepBar, type ReviewPart } from './phone';
import { composerKey, editKey, UnifiedDiff, type Composer, type UnifiedDiffHandle } from './UnifiedDiff';
import { useReview } from './useReview';
import { ResizableAside } from '../../components/ResizableAside';
import { MAIN_MIN_CLASS, PANELS } from '../../lib/panels';
import { usePhone } from '../../lib/phone';

const SplitDiff = lazy(() => import('./SplitDiff'));

keymap.define('review.nextFile', ['J']);
keymap.define('review.prevFile', ['K']);
keymap.define('review.nextHunk', [']']);
keymap.define('review.prevHunk', ['[']);

const ARCHIVED_AS: Record<ArchiveReason, string> = {
  merged: 'merged and archived',
  discarded: 'discarded and archived',
  completed: 'completed and archived',
  'archived-by-user': 'archived',
};

function Gone() {
  return <EmptyState icon="source-control" title="This agent is gone" description="It may have been removed. Pick another worktree from Source control." className="flex-1" />;
}

/**
 * The agent is not on the Wall. A merge (or a merged PR) archives it, so look it up in the archive
 * before claiming it is gone, and offer to open it read-only in Focus.
 */
function NotLive({ agentId }: { agentId: string }) {
  const archived = useArchive((s) => s.byId[agentId]);
  const [lookedUp, setLookedUp] = useState<string | null>(null);
  useEffect(() => {
    if (archived) return;
    let cancelled = false;
    void useArchive
      .getState()
      .fetchOne(agentId)
      .finally(() => !cancelled && setLookedUp(agentId));
    return () => {
      cancelled = true;
    };
  }, [agentId, archived]);
  if (archived?.archived) {
    return (
      <EmptyState
        icon="archive"
        title={`${archived.title} was ${ARCHIVED_AS[archived.archived.reason]}`}
        description="There is nothing left to review here. Its transcript stays available, read-only."
        className="flex-1"
        action={
          <Button icon="agents" onClick={() => navigate('focus', { agentId })}>
            Open in Focus
          </Button>
        }
      />
    );
  }
  if (lookedUp !== agentId) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Spinner label="Looking for this agent" />
      </div>
    );
  }
  return <Gone />;
}

export default function ReviewScreen() {
  const route = useRouter((s) => s.route);
  const routeAgentId = route.screen === 'review' ? route.params.agentId : undefined;
  const live = useAgent(routeAgentId);
  // An artifact agent never submits for review (ADR 0017): it has no branch or diff, and Review never
  // lists it. Its artifact's Agent panel shows its turns.
  const artifactAgent = Boolean(live?.artifactId);
  const agentId = artifactAgent ? undefined : routeAgentId;
  const agent = artifactAgent ? undefined : live;
  const projects = useProjects((s) => s.list);
  useGitData(agent ? [agent.projectId] : []);
  const git = useProjectGit(agent?.projectId);
  const byProject = useGit((s) => s.byProject);
  const worktree = agentId ? findWorktree(byProject, agentId) : undefined;
  const root = worktree?.path ?? agent?.worktreePath;

  const review = useReview(agentId);
  const { files, comments, viewed } = review;
  const [selected, setSelected] = useState(0);
  const [view, setView] = useState<'unified' | 'split'>('unified');
  const phone = usePhone();
  // Side by side needs width: a phone shows the unified diff and leaves the choice as it is for a wide window.
  const shownView = phone ? 'unified' : view;
  const [part, setPart] = useState<ReviewPart>('files');
  const mainRef = useRef<HTMLElement>(null);
  /** On a phone: go to the diff, with the focus, whose button is hidden now. */
  const showDiff = useCallback(() => {
    setPart('diff');
    if (isPhone()) requestAnimationFrame(() => mainRef.current?.focus({ preventScroll: true }));
  }, []);
  const [composer, setComposer] = useState<Composer | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [hunk, setHunk] = useState(0);
  // Unsent comment text per location (path + side + line). Kept in a ref so typing doesn't re-render
  // the whole diff; `draftKeys` mirrors which locations hold text, for the line markers.
  const drafts = useRef(new Map<string, string>());
  const [draftKeys, setDraftKeys] = useState<ReadonlySet<string>>(() => new Set());
  const setDraft = useCallback((key: string, body: string) => {
    if (body.trim()) drafts.current.set(key, body);
    else drafts.current.delete(key);
    const has = drafts.current.has(key);
    setDraftKeys((prev) => {
      if (prev.has(key) === has) return prev;
      const next = new Set(prev);
      if (has) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const getDraft = useCallback((key: string) => drafts.current.get(key) ?? '', []);
  const diffRef = useRef<UnifiedDiffHandle>(null);
  /** Where to go in the file that opens next: a comment's line, or its last change (stepping back into it). */
  const pendingPlace = useRef<{ line: number; side: 'old' | 'new' } | 'last-hunk' | undefined>(undefined);

  const file = files[Math.min(selected, Math.max(0, files.length - 1))];
  const totals = useMemo(() => files.reduce((t, f) => ({ add: t.add + f.additions, del: t.del + f.deletions }), { add: 0, del: 0 }), [files]);
  const fileComments = useMemo(() => comments.filter((c) => c.path === file?.path), [comments, file?.path]);

  useEffect(() => {
    setSelected(0);
    setPart('files');
    setComposer(null);
    drafts.current.clear();
    setDraftKeys(new Set());
  }, [agentId]);

  // Open on the file the route names (Focus > Inspector rows), once per navigation: once this
  // route has been applied, the user's own picks and reloads never snap back to it, and a later
  // navigation without a path keeps whatever is selected. A path not in the diff is ignored.
  const routePath = route.screen === 'review' ? route.params.path : undefined;
  const appliedRoute = useRef<unknown>(null);
  useEffect(() => {
    if (!routePath || appliedRoute.current === route) return;
    if (review.loading || review.loadedFor !== agentId) return;
    appliedRoute.current = route;
    const i = files.findIndex((f) => f.path === routePath);
    if (i >= 0) {
      setSelected(i);
      setPart('diff');
      setHunk(0);
      setComposer(null);
    }
  }, [route, routePath, agentId, files, review.loading, review.loadedFor]);

  const selectFile = useCallback(
    (i: number) => {
      if (!files.length) return;
      setSelected((i + files.length) % files.length);
      setHunk(0);
      setComposer(null);
    },
    [files.length],
  );

  const hunkCount = file ? (file.patch.match(/^@@ /gm)?.length ?? 0) : 0;

  // After switching file to jump to a comment or back to its last change, scroll there once the diff is rendered.
  useEffect(() => {
    const place = pendingPlace.current;
    pendingPlace.current = undefined;
    if (place === undefined) return;
    if (place !== 'last-hunk') {
      requestAnimationFrame(() => diffRef.current?.scrollToLine(place.line, place.side));
    } else if (hunkCount > 1) {
      setHunk(hunkCount - 1);
      requestAnimationFrame(() => diffRef.current?.scrollToHunk(hunkCount - 1));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per file opened
  }, [file?.path]);

  /** Past the last change comes the next file's first, before the first the previous file's last. */
  const stepHunk = (dir: 1 | -1) => {
    if (shownView !== 'unified') return;
    const next = hunk + dir;
    if (next >= 0 && next < hunkCount) {
      setHunk(next);
      diffRef.current?.scrollToHunk(next);
    } else if (files[selected + dir]) {
      if (dir === -1) pendingPlace.current = 'last-hunk';
      selectFile(selected + dir);
    }
  };

  /** Closes the comment box and throws its text away. */
  const discardComposer = () => {
    if (composer) setDraft(composerKey(composer), '');
    setComposer(null);
    setDiscarding(false);
  };

  // Right-click (or the Menu key on) a file in the list: open it in Files, copy its path, reveal it,
  // or mark it viewed without opening it.
  const fileMenu = useContextMenu<FileDiff>({ keyOffset: 24, onOpen: (via) => trackContextMenuOpened('review_file', via) });
  const fileMenuItems = (f: FileDiff | undefined): ContextMenuEntry[] => {
    if (!f) return [];
    const deleted = f.status === 'deleted';
    const notOnDisk = deleted ? 'This file was deleted in this change' : !root ? "This agent's worktree is gone" : undefined;
    const seen = viewed.has(f.path);
    return [
      {
        id: 'open',
        label: 'Open in Files',
        icon: 'file',
        disabled: Boolean(notOnDisk),
        title: notOnDisk,
        onSelect: () => root && navigate('files', { root, path: f.path }),
      },
      { id: 'sep-1', separator: true },
      { id: 'copy-rel', label: 'Copy relative path', onSelect: () => void copyText(f.path, 'relative path') },
      {
        id: 'copy-path',
        label: 'Copy full path',
        icon: 'link',
        disabled: !root,
        title: root ? undefined : "This agent's worktree is gone",
        onSelect: () => root && void copyText(joinPath(root, f.path), 'path'),
      },
      {
        id: 'reveal',
        label: revealLabel(),
        icon: 'external-link',
        disabled: Boolean(notOnDisk),
        title: notOnDisk,
        onSelect: () => {
          if (!root) return;
          oide.invoke('shell.revealPath', { path: joinPath(root, f.path) }).catch((err: unknown) => toast(ipcErrorMessage(err), 'error'));
        },
      },
      { id: 'sep-2', separator: true },
      {
        id: 'viewed',
        label: seen ? 'Mark as not viewed' : 'Mark as viewed',
        icon: 'check',
        onSelect: () => void review.toggleViewed(f.path, !seen),
      },
    ];
  };

  useKeymapScope('review', {
    'review.nextFile': () => selectFile(selected + 1),
    'review.prevFile': () => selectFile(selected - 1),
    'review.nextHunk': () => stepHunk(1),
    'review.prevHunk': () => stepHunk(-1),
  });

  const noChanges = !review.loading && !review.error && files.length === 0;
  const noChangesText = <EmptyState icon="source-control" title="No changes yet" description="This worktree has no changes against its base." className="flex-1" />;

  /** The box under the diff is open: on a phone it takes the place of what else is around the diff. */
  const writing = phone && composer !== null && composer.path === file?.path;

  const breadcrumb = (
    <HeaderSlot name="title">
      <nav aria-label="Breadcrumb" className="text-ink-3 text-[12.5px] flex gap-1.5 items-center whitespace-nowrap min-w-0 touch:h-11 phone:overflow-hidden">
        <a
          href="#source-control"
          className="text-link no-underline hover:text-link-hover touch:leading-[44px]"
          onClick={(e) => {
            e.preventDefault();
            navigate('source-control');
          }}
        >
          Source control
        </a>
        {agent && (
          <>
            {/* A phone has room for the title only. */}
            <span aria-hidden="true" className="phone:hidden">
              /
            </span>
            <span className="phone:hidden">{projectName(projects, agent.projectId)}</span>
          </>
        )}
        <span aria-hidden="true">/</span>
        <span className="text-ink truncate" aria-current="page">
          Review{agent ? `: ${agent.title}` : ''}
        </span>
      </nav>
    </HeaderSlot>
  );

  if (!agent) {
    return (
      <>
        {breadcrumb}
        <main className="flex-1 flex">{agentId ? <NotLive agentId={agentId} /> : <Gone />}</main>
      </>
    );
  }
  return (
    <>
      {breadcrumb}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {phone && <PartSwitch part={part} onPart={setPart} files={files.length} comments={comments.length} />}
        <div className="relative flex-1 min-w-0 min-h-0 flex">
          <ResizableAside part={{ shown: part === 'files' }} panel={PANELS.reviewFiles} aria-label="Changed files" className="flex flex-col gap-0.5 px-2.5 py-3.5 bg-panel border-r border-line box-border min-h-0">
            <div className="flex items-center justify-between px-1.5 pb-2">
              <h2 className="m-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">
                {files.length} {files.length === 1 ? 'file' : 'files'} changed
              </h2>
              <span className="font-mono text-[11px]">
                <span className="text-ok">+{totals.add}</span>{' '}
                <span className="text-bad">
                  {MINUS}
                  {totals.del}
                </span>
              </span>
            </div>
            <ul className="list-none m-0 p-0 font-mono flex flex-col gap-px text-[11.5px] overflow-auto min-h-0" aria-label="Files">
              {review.loading && !files.length && (
                <li className="px-2 py-1.5">
                  <Spinner size={12} label="Loading the diff" />
                </li>
              )}
              {review.error && <li className="px-2 py-1.5 font-sans text-[12px] text-bad">{review.error}</li>}
              {files.map((f, i) => {
                const current = f === file;
                const seen = viewed.has(f.path);
                return (
                  <li key={f.path} className="flex shrink-0">
                    <button
                      type="button"
                      aria-current={current ? 'true' : undefined}
                      title={f.path}
                      onClick={() => {
                        // On a phone the file that is open already keeps its place and its comment box.
                        if (!phone || !current) selectFile(i);
                        showDiff();
                      }}
                      {...fileMenu.bind(f)}
                      className={`w-full min-w-0 flex gap-2 items-center px-2 py-1.5 border-0 rounded-sm text-left font-mono text-[11.5px] phone:text-[13px] cursor-pointer touch:min-h-11 ${
                        current || (fileMenu.open && fileMenu.target === f) ? 'bg-selected text-ink' : `bg-transparent hover:bg-raised ${seen ? 'text-ink-3' : 'text-ink-2'}`
                      }`}
                    >
                      {current ? (
                        <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
                      ) : seen ? (
                        <span className="w-1.5 shrink-0 flex justify-center text-ink-3">
                          <svg viewBox="0 0 24 24" width="10" height="10" className="ico" style={{ width: 10, height: 10 }} role="img" aria-label="Viewed">
                            <path d="M5 12l5 5 9-10" />
                          </svg>
                        </span>
                      ) : (
                        <span aria-hidden="true" className="w-1.5 h-1.5 shrink-0" />
                      )}
                      <span className="flex-1 truncate phone:whitespace-normal phone:wrap-anywhere">{listName(f.path)}</span>
                      {f.additions > 0 && <span className="text-ok">+{f.additions}</span>}
                      {f.deletions > 0 && (
                        <span className="text-bad">
                          {MINUS}
                          {f.deletions}
                        </span>
                      )}
                    </button>
                    {/* The right-click menu, for a finger: a long press opens it too, but nothing shows that. */}
                    <span className="hidden touch:contents phone:contents">
                      <IconButton
                        icon="more"
                        aria-label={`More for ${f.path}`}
                        aria-haspopup="menu"
                        aria-expanded={fileMenu.open && fileMenu.target === f}
                        onClick={(e) => fileMenu.openFrom(e.currentTarget, f)}
                      />
                    </span>
                  </li>
                );
              })}
            </ul>
            {/* On a phone the diff, where a wide window says this, is another part. */}
            {phone && noChanges && noChangesText}
            {fileMenu.menu(fileMenuItems, (f) => (f ? `Actions for ${f.path}` : 'File actions'))}
            <div className="flex-1" />
            {!phone && (
              <div role="group" aria-label="Diff view" className="flex gap-1 p-1 rounded-md bg-card mt-2">
                {(['unified', 'split'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={view === v}
                    onClick={() => setView(v)}
                    className={`flex-1 h-7 border-0 rounded-sm text-[12px] cursor-pointer ${view === v ? 'bg-selected text-ink' : 'bg-transparent text-ink-3 hover:text-ink'}`}
                  >
                    {v === 'unified' ? 'Unified' : 'Split'}
                  </button>
                ))}
              </div>
            )}
          </ResizableAside>

          {/* Hidden, not removed and not `display: none`: the diff keeps its place, and a comment that is being written its text. */}
          <main
            ref={mainRef}
            tabIndex={phone ? -1 : undefined}
            className={`flex-1 ${MAIN_MIN_CLASS} min-h-0 flex flex-col outline-none`}
            style={phone && part !== 'diff' ? { visibility: 'hidden' } : undefined}
          >
            {file ? (
              <>
                <div className="flex items-center gap-2.5 px-5 py-3 phone:px-3 phone:py-1.5 phone:gap-y-0 border-b border-line flex-wrap">
                  <h2
                    className="m-0 font-mono font-normal text-[12.5px] flex-1 min-w-0 truncate phone:basis-full"
                    title={file.status === 'renamed' && file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                  >
                    {file.status === 'renamed' && file.oldPath ? `${file.oldPath} → ` : ''}
                    {file.path}
                    {file.status === 'added' && <span className="sr-only"> (new file)</span>}
                    {file.status === 'deleted' && <span className="sr-only"> (deleted)</span>}
                  </h2>
                  {!writing && (
                    <label className="flex items-center gap-1.5 text-[12px] text-ink-2 cursor-pointer touch:min-h-11 phone:flex-1">
                      <input type="checkbox" className="accent-accent" checked={viewed.has(file.path)} onChange={(e) => void review.toggleViewed(file.path, e.target.checked)} />
                      Viewed
                    </label>
                  )}
                  {!writing && root && file.status !== 'deleted' && (
                    <a
                      href="#files"
                      className="text-[12px] text-link underline underline-offset-2 hover:text-link-hover touch:min-h-11 touch:inline-flex touch:items-center"
                      onClick={(e) => {
                        e.preventDefault();
                        navigate('files', { root, path: file.path });
                      }}
                    >
                      Open in editor
                    </a>
                  )}
                </div>
                {shownView === 'unified' ? (
                  <UnifiedDiff
                    ref={diffRef}
                    file={file}
                    comments={fileComments}
                    composer={composer}
                    docked={phone}
                    onOpenComposer={setComposer}
                    getDraft={getDraft}
                    onDraftChange={setDraft}
                    draftKeys={draftKeys}
                    // Esc only closes the box: the typed comment stays as a draft, so a reflexive Esc loses nothing.
                    onCloseComposer={() => setComposer(null)}
                    onCancelComposer={() => {
                      // Cancel is an explicit discard. A finger lands on it by accident, so there it asks before text is lost.
                      if (composer && drafts.current.has(composerKey(composer)) && (isTouch() || isPhone())) setDiscarding(true);
                      else discardComposer();
                    }}
                    onHunkInView={setHunk}
                    onAddComment={async (body) => {
                      if (!composer) return;
                      try {
                        if (composer.editing) await review.updateComment(composer.editing.id, body);
                        else await review.addComment(composer.path, composer.line, body, composer.removed ? 'old' : 'new');
                        const key = composerKey(composer);
                        setDraft(key, '');
                        // The user may have opened another line while this was saving; leave that one open.
                        setComposer((c) => (c && composerKey(c) === key ? null : c));
                      } catch (err) {
                        toast(`Couldn't ${composer.editing ? 'save' : 'add'} the comment: ${err instanceof Error ? err.message : String(err)}`, 'error');
                      }
                    }}
                    onDeleteComment={(id) =>
                      void review.deleteComment(id).then(
                        () => {
                          setDraft(editKey(id), '');
                          setComposer((c) => (c?.editing?.id === id ? null : c));
                        },
                        () => toast("Couldn't delete the comment", 'error'),
                      )
                    }
                  />
                ) : (
                  <Suspense
                    fallback={
                      <div className="flex-1 flex items-center justify-center">
                        <Spinner label="Loading the split view" />
                      </div>
                    }
                  >
                    <SplitDiff file={file} root={root} />
                  </Suspense>
                )}
                {!writing && (
                  <StepBar
                    file={selected}
                    files={files.length}
                    onFile={(dir) => selectFile(selected + dir)}
                    hunk={hunk}
                    hunks={hunkCount}
                    onHunk={shownView === 'unified' ? stepHunk : undefined}
                  />
                )}
              </>
            ) : (
              // The error state stays mounted while retrying, so focus stays on "Try again".
              (review.error ? (
                <EmptyState
                  role="alert"
                  icon="alert-circle"
                  title="Couldn't load the changes"
                  description={review.error}
                  className="flex-1"
                  action={
                    <Button icon="refresh" aria-busy={review.loading} onClick={() => !review.loading && void review.reload()}>
                      {review.loading ? 'Trying again…' : 'Try again'}
                    </Button>
                  }
                />
              ) : (
                noChanges && noChangesText
              ))
            )}
          </main>

          <SummaryPanel
            shown={part === 'summary'}
            agent={agent}
            worktree={worktree}
            comments={comments}
            prAvailable={git.prAvailable}
            prReason={git.prReason}
            nothingToPush={noChanges && worktree !== undefined && worktree.ahead === 0 && !(agent.pr ?? worktree.pr)}
            onSendFeedback={review.sendFeedback}
            sensitiveFiles={files.flatMap((f) => (f.sensitive ? [{ path: f.path, reason: f.sensitive }] : []))}
            onJump={(path, line, side = 'new') => {
              const i = files.findIndex((f) => f.path === path);
              if (i < 0) return;
              // The split choice is for wide windows: a phone, which shows the unified diff anyway, leaves it alone.
              if (!phone) setView('unified');
              showDiff();
              if (i === selected) {
                if (line !== undefined) diffRef.current?.scrollToLine(line, side);
              } else {
                pendingPlace.current = line !== undefined ? { line, side } : undefined;
                selectFile(i);
              }
            }}
          />
        </div>
      </div>
      <Dialog
        open={discarding && composer !== null}
        onClose={() => setDiscarding(false)}
        title={composer?.editing ? 'Throw your changes away?' : 'Throw this comment away?'}
        description={composer?.editing ? 'The comment stays as it was.' : 'It was not added to the feedback yet.'}
        width={400}
        footer={
          <>
            <Button variant="secondary" size={32} onClick={() => setDiscarding(false)}>
              Keep writing
            </Button>
            <Button variant="danger" size={32} onClick={discardComposer}>
              Throw away
            </Button>
          </>
        }
      />
    </>
  );
}
