import { z } from 'zod';
import { PermissionMode } from '../../agent.js';
import { ArtifactCreatedFrom, ArtifactKind, FigmaConnectorState } from '../../artifacts.js';
import { ArtifactFiledVia } from '../../artifacts.js';
import { CountBucket } from '../buckets.js';
import { Ms, SmallCount, def } from '../define.js';
import { VideoAspect } from '../../video-export.js';
import { VideoVoiceId } from '../../video-voices.js';
import { WebReadKind, WebReadOutcome } from '../../evidence.js';
import { ResearchDepth, ResearchHandoffTo, ResearchSource } from '../../research.js';
import { ModelFamilyValue } from '../values.js';

/** Artifacts: create, import, export, compare, versions, artifact agents and the Figma connector. */
export const ARTIFACT_EVENTS = {
  artifact_created: def({
    from: 'main',
    question:
      'Do people make artifacts in oIDE (New artifact › Create) more than they import them, which kinds, do they keep them in the repo or personal, and do designs start from a reference, a sketch or a whiteboard instead of a blank page?',
    props: z.object({ kind: ArtifactKind, location: z.enum(['repo', 'app_data']), from: ArtifactCreatedFrom }),
  }),
  artifact_imported: def({
    from: 'main',
    question:
      'How do people bring artifacts in (a link with pasted content, one exported file, several files, a folder, files of the phone or computer the browser runs on), which kinds, and how many are React?',
    props: z.object({
      source: z.enum(['link_content', 'file', 'files', 'folder', 'device']),
      kind: ArtifactKind,
      linked: z.boolean(),
      format: z.enum(['html', 'react', 'svg', 'markdown', 'excalidraw', 'kanban']),
      /** Files in the new artifact (multi-file imports, ADR 0014). */
      files: CountBucket.optional(),
    }),
  }),
  artifact_import_refused: def({
    from: 'main',
    question: 'Why are imports refused before anything is created (no content, a bad link, the wrong kind, too big, a file name that is not allowed)?',
    props: z.object({ reason: z.enum(['no_content', 'bad_link', 'wrong_kind', 'too_large', 'stub_content', 'bad_path', 'other']) }),
  }),
  figma_connector_checked: def({
    from: 'main',
    question:
      'When people paste a Figma link in New artifact, is the Figma connector of their Claude Code CLI there (connected, waiting for sign-in, failing or missing), and do they press Check again after fixing it (ADR 0047)?',
    props: z.object({ state: FigmaConnectorState, refresh: z.boolean() }),
  }),
  artifact_retrieval_started: def({
    from: 'main',
    question: 'How often do people have an agent retrieve a linked artifact (a new link, Update, Retry), of which kind, and from where (a claude.ai link or a Figma frame, ADR 0047)?',
    props: z.object({ trigger: z.enum(['import', 'update', 'retry']), kind: ArtifactKind, source: z.enum(['claude', 'figma']) }),
  }),
  artifact_retrieval_finished: def({
    from: 'main',
    question:
      'Do agent retrievals of claude.ai artifacts work: how many end ready, fail (no tool can read the link, bad files), are cancelled, or lose their agent, and how many files do they bring?',
    props: z.object({
      trigger: z.enum(['import', 'update', 'retry']),
      outcome: z.enum(['ready', 'failed', 'cancelled', 'agent_stopped']),
      kind: ArtifactKind,
      files: CountBucket,
    }),
  }),
  artifact_exported: def({
    from: 'main',
    question:
      'Do designs leave oIDE, and how: a PNG (the preview size or the full page, at 1× or 2×), a PDF, a copy on the clipboard, or their files saved to a folder; and of the entry page, a variation or another page?',
    props: z.object({ format: z.enum(['png', 'png_full_page', 'pdf', 'clipboard', 'files']), scale: z.enum(['1x', '2x']), page: z.enum(['entry', 'variant', 'other']) }),
  }),
  artifact_export_revealed: def({
    from: 'main',
    question: "After an export, do people open the file's folder from the done toast (Show in folder)?",
    props: z.object({}),
  }),
  artifact_video_export_started: def({
    from: 'main',
    question:
      'Do people export designs as videos (ADR 0052), at which length and shape, and with which voice-over, if any? Never the goal, the design or the folder.',
    props: z.object({
      duration: z.enum(['15', '30', '60', '90']),
      voice: z.boolean(),
      /** `none` when the video has no voice-over. */
      voice_id: z.union([VideoVoiceId, z.literal('none')]),
      aspect: VideoAspect,
    }),
  }),
  artifact_video_take: def({
    from: 'main',
    question:
      'How often does a video agent deliver a take, and how often does it fail; how many takes (replies asking for changes) does a session take; does a saved take carry valid scenes (video/scenes.json)? Never the note, the reason, the scenes or the path.',
    props: z.object({ outcome: z.enum(['saved', 'failed']), take: CountBucket, scenes: z.enum(['valid', 'invalid', 'missing']).optional() }),
  }),
  artifact_video_export_closed: def({
    from: 'main',
    question: 'When people archive a video export session, how many takes did it save?',
    props: z.object({ takes: CountBucket }),
  }),
  artifact_video_take_played: def({
    from: 'renderer',
    question:
      'Do people watch a take inside oIDE (the player under the delivery in Focus, or Play on the Wall tile) before they reply with changes, and which takes? Never the note, the path or the goal.',
    props: z.object({ take: CountBucket, where: z.enum(['focus', 'wall']) }),
  }),
  artifact_video_comments_sent: def({
    from: 'renderer',
    question:
      'Do people comment on a take at its moments (Comment here under the player in Focus) and send the comments to the agent, how many at once, do they send frames with them, and do they comment scene by scene (a comment naming a scene of video/scenes.json)? Never the comments, their times, the scenes, the note or the take.',
    props: z.object({ comments: CountBucket, withFrames: z.boolean(), withScenes: z.boolean() }),
  }),
  artifact_thumbnail_rendered: def({
    from: 'main',
    question: 'How long does main take to snapshot a design for its Artifacts card (once per version), and how often does the snapshot fail or time out?',
    props: z.object({ outcome: z.enum(['ok', 'failed', 'timeout']), duration_ms: Ms, react: z.boolean() }),
  }),
  artifact_host_answered: def({
    from: 'renderer',
    question:
      'Do artifact previews need web assets (fonts, images, scripts from other sites), and when oIDE asks, do people allow a site once, always, or deny it?',
    props: z.object({ decision: z.enum(['once', 'always', 'deny']) }),
  }),
  artifact_design_check: def({
    from: 'renderer',
    question:
      'Do people run the design checks on a preview (Preview › Check), which problems do designs have (low contrast, missing alt text, unnamed controls, small tap targets, overflow) and how many, and does the cap of 100 findings get hit?',
    props: z.object({
      contrast: CountBucket,
      alt: CountBucket,
      name: CountBucket,
      tap_size: CountBucket,
      overflow: CountBucket,
      truncated: z.boolean(),
      /** The check ran on the live preview of unsaved edits (absent before it existed: the saved version). */
      draft: z.boolean().optional(),
    }),
  }),
  artifact_preview_size: def({
    from: 'renderer',
    question:
      'Do people check designs at phone and tablet widths, and which Preview size do they pick (Fit, Desktop 1440, Tablet 768, Mobile 390, a Custom width), in landscape, from Preview or Compare, by click or shortcut?',
    props: z.object({
      size: z.enum(['fit', 'desktop', 'tablet', 'mobile', 'custom']),
      /** Landscape on (absent before it existed). */
      landscape: z.boolean().optional(),
      /** Where it was changed (absent before Compare had the switch: Preview, or a Canvas frame opened in Preview). */
      where: z.enum(['preview', 'compare', 'canvas']).optional(),
      /** A click on the switch or its keyboard shortcut (absent before shortcuts existed). */
      via: z.enum(['click', 'key']).optional(),
    }),
  }),
  doc_outline_jump: def({
    from: 'renderer',
    question: "Do people move around long doc artifacts with the Preview's Outline, and how long are the docs they use it on (their number of headings)?",
    props: z.object({ headings: CountBucket }),
  }),
  artifact_compare_opened: def({
    from: 'renderer',
    question:
      "Do people review an artifact's versions by looking at them (Compare › Visual: a design's two versions rendered side by side or overlaid) or by reading the code diff, and for which kinds of artifact?",
    props: z.object({ view: z.enum(['visual', 'code']), kind: ArtifactKind }),
  }),
  artifact_compare_layout: def({
    from: 'renderer',
    question:
      "When people compare two versions, how do they look for what changed: a design side by side, as a wipe overlay, faded over each other (Opacity) or as a Difference that lights up changed pixels; code side by side or inline?",
    props: z.object({ layout: z.enum(['side_by_side', 'overlay', 'opacity', 'difference', 'code_side_by_side', 'code_inline']) }),
  }),
  artifact_version_restored: def({
    from: 'renderer',
    question: 'Do people restore past versions of an artifact, and from where: the grid\'s detail pane, the open view\'s History or Compare?',
    props: z.object({ from: z.enum(['grid', 'history', 'compare']), kind: ArtifactKind }),
  }),
  artifact_variants: def({
    from: 'renderer',
    question:
      'Do people explore design variations (Agent panel › Explore variations…), look at them full size or beside the current page, and do they pick one (Use this one) or throw them away (Discard), and do they take that back (Undo)? How many variations are there to choose from?',
    props: z.object({ action: z.enum(['requested', 'opened', 'compared', 'used', 'discarded', 'undone']), count: CountBucket }),
  }),
  artifact_agent_started: def({
    from: 'main',
    question:
      'Do people work on artifacts with an agent in the open view, on which kinds, in which permission mode, and how often do they start one alongside live conversations of the same artifact (`alongside`: how many were live)?',
    props: z.object({ kind: ArtifactKind, mode: PermissionMode, alongside: CountBucket }),
  }),
  research_started: def({
    from: 'main',
    question:
      'Do people research a question with a research agent before they plan (ADR 0056): where do they start it, how deep, how much context and how many links and screenshots do they give it, in which mode and on which model, and is it started on a board, a design or a doc? Never the question, a title, a URL, a query or a source.',
    props: z.object({
      source: ResearchSource,
      depth: ResearchDepth,
      context: CountBucket,
      urls: CountBucket,
      images: CountBucket,
      mode: PermissionMode,
      model: z.union([z.literal('default'), ModelFamilyValue]),
      from: z.enum(['board', 'design', 'doc', 'none']),
    }),
  }),
  research_handoff: def({
    from: 'main',
    question:
      "Does research lead to work (ADR 0056): is a research record turned into cards, a design or a doc, started from its buttons or by its research agent when asked, and does the person accept the agent's request (started), decline it, or does oIDE refuse it?",
    props: z.object({ to: ResearchHandoffTo, via: z.enum(['button', 'agent']), outcome: z.enum(['started', 'declined', 'refused']) }),
  }),
  web_page_read: def({
    from: 'main',
    question:
      "Do the subagents of research agents read public pages word for word (web_read, ADR 0072), web pages or PDFs, a whole page, a further part of a long one or the places where a text occurs, and how often does that fail, and why (drawn by script, not text, refused, no such page, a sign-in, blocked by the site, too many redirects, timed out, unreachable; a PDF that is too large, damaged, encrypted, scanned or too costly to read)? Never a URL, a host, the text looked for or anything of the page.",
    props: z.object({ outcome: WebReadOutcome, how: z.enum(['page', 'part', 'find']), kind: WebReadKind }),
  }),
  artifact_committed: def({
    from: 'main',
    question: 'Do people commit the work of an artifact agent on a repo artifact, and how many files go in one commit?',
    props: z.object({ kind: ArtifactKind, files: CountBucket, with_agent: z.boolean() }),
  }),
  artifact_moved: def({
    from: 'main',
    question:
      'Do people move artifacts between Personal and a project\'s repository after making them, which way, which kinds, and how much history (versions) goes with them?',
    props: z.object({ to: z.enum(['repo', 'app_data']), kind: ArtifactKind, versions: CountBucket }),
  }),
  artifact_move_refused: def({
    from: 'main',
    question:
      'Why are artifact moves refused: a retrieval or an agent still working, already there, no project for the repository, an unknown project, or something else (such as design rules that would break)?',
    props: z.object({ reason: z.enum(['busy_retrieval', 'busy_agent', 'same_location', 'needs_project', 'unknown_project', 'other']) }),
  }),
  artifact_folder_created: def({
    from: 'main',
    question: 'Do people organise their artifact library into folders (ADR 0053), and do they nest them or keep one level?',
    props: z.object({ nested: z.boolean() }),
  }),
  artifact_folder_deleted: def({
    from: 'main',
    question:
      'When people delete an artifact folder (which deletes what is in it, ADR 0053 amendment 2026-12-15), how many artifacts and subfolders go with it, and does any artifact fail to delete?',
    props: z.object({ artifacts: CountBucket, subfolders: CountBucket, failed: z.boolean() }),
  }),
  artifacts_filed: def({
    from: 'main',
    question: 'How do people file artifacts into folders (dropped on a folder or through a menu), how many at once, and how often do they take them back out to the root?',
    props: z.object({ count: CountBucket, via: ArtifactFiledVia, to: z.enum(['folder', 'root']) }),
  }),
  artifact_folder_moved: def({
    from: 'main',
    question: 'Do people reorganise their artifact folders after making them (a folder dragged into another, or back to the top), and how often?',
    props: z.object({ via: ArtifactFiledVia, to: z.enum(['folder', 'root']) }),
  }),
  agent_artifact_filed: def({
    from: 'main',
    question:
      'Do agents file the artifacts they create into folders (ADR 0053 amendment 2026-12-14): by naming a folder path or by landing in the folder of the artifact they work on, and do they make new folders doing it?',
    props: z.object({ how: z.enum(['named', 'inherited']), made_folders: z.boolean() }),
  }),
  artifact_design_rules_set: def({
    from: 'main',
    question:
      'Do people give designs a style guide to follow (Design rules), from a doc artifact or a project file, per design or as the project default, how often do they have an agent write it from the code of the project (`generated`), and how often do they turn it off for one design (`none`)?',
    props: z.object({ source: z.enum(['artifact', 'project_file', 'generated', 'none']), project_default: z.boolean() }),
  }),
  artifact_agent_message: def({
    from: 'renderer',
    question: 'Do people point at the preview to give an artifact agent feedback, and how many comments do they send at once?',
    props: z.object({ kind: ArtifactKind, feedback: SmallCount, has_text: z.boolean() }),
  }),
  artifact_pin_review: def({
    from: 'renderer',
    question: "Once an artifact agent saves its next version, do people check the comments they sent against it (Resolve, Resolve all), look at what changed first (Compare) or send them again (Reopen)? And do they move a comment whose element is gone to another one (Re-pin)?",
    props: z.object({ kind: ArtifactKind, action: z.enum(['resolve', 'reopen', 'resolve_all', 'compare', 'repin']) }),
  }),
} as const;
