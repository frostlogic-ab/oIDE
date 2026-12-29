/**
 * A design's More actions › Export › Export video… (ADR 0052, wiki video-export.md): the goal of the video, its
 * length and format, and an optional voice-over (VoicePicker). Make video hands the options to the Viewer, which
 * names unsaved edits first and then sends `artifacts.exportVideo` (exportDesign.ts `exportVideo`). The work then
 * happens in a session on the Wall; this dialog's job ends once that agent is started. A fresh form each time it
 * opens, except the voice and pace, which are remembered (`videoVoicePrefs.ts`). A design without an open project
 * (a Personal one): main answers `needs_project` and the form asks "Run the agent under" (`askProject`); Make video
 * then sends that project.
 */
import { useId, useState } from 'react';
import {
  DEFAULT_VIDEO_ASPECT,
  DEFAULT_VIDEO_DURATION,
  VIDEO_ASPECTS,
  VIDEO_DURATIONS,
  VIDEO_EXPORT_LIMITS,
  type VideoAspect,
  type VideoDurationSec,
  type VideoExportOptions,
  type VideoExportVoice,
} from '@oide/protocol';
import { Button, Dialog, SegmentedControl, Select, TextArea, Toggle } from '@oide/ui';
import { useProjects } from '../../stores/projects';
import type { ExportPage } from './exportDesign';
import { VoicePicker } from './VoicePicker';
import { readVoicePref, saveVoicePref } from './videoVoicePrefs';

export const VIDEO_GOAL_PLACEHOLDER = 'Give a rundown of all the features the app has';

/** The size of the Kokoro weights the video agent downloads on its first voice-over (`q8`, wiki video-voices.md). */
export const VOICE_HINT =
  'A natural voice made on this computer with the open-source Kokoro model. The first export downloads the voice model (about 90 MB).';

export const VIDEO_NOTE =
  "An agent on the Agents screen writes a Remotion project and renders it on this computer. Reply to it to change the video; each change is saved as a new take. Archive it when you're done. It installs Remotion with npm and may ask for permissions. Remotion's licence applies.";

export const VIDEO_PROJECT_HINT = "This design has no project. The video agent runs with the settings of the project you pick; it works in a scratch folder, not in the project's files.";

export const VIDEO_NO_PROJECT = 'The video agent runs under a project. Add a project first, then try again.';

const ASPECT_LABEL: Record<VideoAspect, string> = { '16:9': '16:9 landscape', '9:16': '9:16 vertical', '1:1': '1:1 square' };

export interface ExportVideoDialogProps {
  open: boolean;
  onClose: () => void;
  /** The design's title. */
  title: string;
  /** The page Preview shows, when not the entry (sent as `page`). */
  page?: ExportPage;
  /** While Make video's request runs (main's folder dialog comes first). */
  busy?: boolean;
  /** Main answered `needs_project`: ask which project the agent runs under. */
  askProject?: boolean;
  onSubmit: (options: VideoExportOptions, projectId?: string) => void;
}

export function ExportVideoDialog(props: ExportVideoDialogProps) {
  // Mounted only while open, so every opening starts on a fresh form.
  return props.open ? <ExportVideoForm {...props} /> : null;
}

function ExportVideoForm({ onClose, title, page, busy = false, askProject = false, onSubmit }: ExportVideoDialogProps) {
  const [goal, setGoal] = useState('');
  const [durationSec, setDuration] = useState<VideoDurationSec>(DEFAULT_VIDEO_DURATION);
  const [aspect, setAspect] = useState<VideoAspect>(DEFAULT_VIDEO_ASPECT);
  const [voiceOn, setVoiceOn] = useState(false);
  const [voice, setVoice] = useState<VideoExportVoice>(readVoicePref);
  const projects = useProjects((s) => s.list);
  const [projectId, setProjectId] = useState('');
  const chosen = askProject ? projectId || projects[0]?.id : undefined;
  const projectHint = useId();
  const max = VIDEO_EXPORT_LIMITS.goal;
  const ready = goal.trim().length > 0 && !busy && (!askProject || !!chosen);

  const changeVoice = (v: VideoExportVoice) => {
    setVoice(v);
    saveVoicePref(v);
  };
  const submit = () => {
    if (!ready) return;
    const options: VideoExportOptions = { goal: goal.trim(), durationSec, voice: voiceOn ? voice : null, aspect, ...(page ? { page: page.path } : {}) };
    if (chosen) onSubmit(options, chosen);
    else onSubmit(options);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Export video"
      description={`A short product video of ${title}${page ? ` (${page.label})` : ''}.`}
      width={560}
      showClose
      footer={
        <>
          <Button size={32} onClick={onClose}>
            Cancel
          </Button>
          <Button size={32} variant="primary" disabled={!ready} onClick={submit} title={goal.trim() ? undefined : 'Write a goal for the video first.'}>
            {busy ? 'Starting…' : 'Make video'}
          </Button>
        </>
      }
    >
      <TextArea
        label="Goal"
        placeholder={VIDEO_GOAL_PLACEHOLDER}
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
        maxLength={max}
        rows={3}
        resizable
        required
        autoFocus
        hint={`What the video should get across. ${goal.length} / ${max}`}
      />
      <div className="flex flex-wrap gap-x-6 gap-y-3.5">
        <div className="flex flex-col gap-1.5">
          <span aria-hidden="true" className="text-[12px] font-semibold text-ink-2">
            Length
          </span>
          <SegmentedControl
            label="Length"
            variant="inset"
            value={String(durationSec)}
            onChange={(v) => setDuration(Number(v) as VideoDurationSec)}
            options={VIDEO_DURATIONS.map((d) => ({ value: String(d), label: `${d} s` }))}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span aria-hidden="true" className="text-[12px] font-semibold text-ink-2">
            Format
          </span>
          <SegmentedControl label="Format" variant="inset" value={aspect} onChange={setAspect} options={VIDEO_ASPECTS.map((a) => ({ value: a, label: ASPECT_LABEL[a] }))} />
        </div>
      </div>
      <div className="flex flex-col gap-3">
        <Toggle checked={voiceOn} onChange={setVoiceOn} label="Voice-over" className="self-start" />
        {voiceOn && (
          <>
            <VoicePicker value={voice} onChange={changeVoice} />
            <p className="m-0 text-[12px] text-ink-3 leading-[1.45]">{VOICE_HINT}</p>
          </>
        )}
      </div>
      {askProject &&
        (projects.length ? (
          <div className="flex flex-col gap-1.5">
            <Select
              label="Run the agent under"
              size={28}
              options={projects.map((p) => ({ value: p.id, label: p.name }))}
              value={chosen ?? ''}
              onChange={(e) => setProjectId(e.target.value)}
              aria-describedby={projectHint}
              containerClassName="gap-1.5"
              autoFocus
            />
            <span id={projectHint} className="text-[12px] text-ink-3 leading-[1.45]">
              {VIDEO_PROJECT_HINT}
            </span>
          </div>
        ) : (
          <p role="alert" className="m-0 text-[12px] text-ink-2 leading-[1.45]">
            {VIDEO_NO_PROJECT}
          </p>
        ))}
      <p className="m-0 text-[12px] text-ink-3 leading-[1.45] rounded-lg border border-line-2 bg-chrome px-3 py-2.5">{VIDEO_NOTE}</p>
    </Dialog>
  );
}
