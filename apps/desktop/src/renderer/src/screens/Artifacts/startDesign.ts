/**
 * A new design whose agent starts at once (screen-artifacts.md › Start from, Turn into a design…):
 * `artifacts.create`, then (with `keepReferences`) the images saved under `references/` with
 * `artifacts.writeFiles`, then `artifacts.startAgent` with the brief and the images. The design is
 * made even when its references cannot be saved or its agent cannot start; the caller opens it on
 * the Agent panel either way, and `error` / `referencesError` say what went wrong.
 */
import type { AgentSummary, ArtifactCreatedFrom, ArtifactMeta, ImageAttachment, MessageAttachment } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { referencePaths, referencesNote } from './model';

export interface StartDesignInput {
  title: string;
  projectId: string;
  location: 'repo' | 'app-data';
  from: Exclude<ArtifactCreatedFrom, 'blank'>;
  /** The agent's first message. */
  text: string;
  attachments: readonly MessageAttachment[];
  /**
   * New artifact › Start from: also save the images in the design, under `references/`, so later
   * conversations (and the user, in Files) still have them; the brief then names their paths.
   */
  keepReferences?: boolean;
}

export interface StartedDesign {
  meta: ArtifactMeta;
  /** The design's agent, or `null` when it could not start (`error` says why). */
  agent: AgentSummary | null;
  error?: string;
  /** Why the reference images could not be saved in the design (the agent still gets them). */
  referencesError?: string;
}

/** Throws only when the design itself could not be created. */
export async function startDesign(input: StartDesignInput): Promise<StartedDesign> {
  let meta = await oide.invoke('artifacts.create', {
    title: input.title,
    kind: 'design',
    projectId: input.projectId,
    location: input.location,
    from: input.from,
  });
  let text = input.text;
  let referencesError: string | undefined;
  const images = input.keepReferences
    ? input.attachments.filter((a): a is ImageAttachment => a.kind === 'image')
    : [];
  if (images.length) {
    const paths = referencePaths(images);
    try {
      meta = await oide.invoke('artifacts.writeFiles', {
        id: meta.id,
        files: images.map((img, i) => ({
          path: paths[i]!,
          encoding: 'base64' as const,
          data: img.dataBase64,
        })),
        baseVersion: meta.version,
        note: images.length === 1 ? 'Kept the reference image' : `Kept the ${images.length} reference images`,
      });
      text = `${text}\n\n${referencesNote(paths)}`;
    } catch (err) {
      referencesError = ipcErrorMessage(err);
    }
  }
  const extra = referencesError ? { referencesError } : {};
  try {
    const agent = await oide.invoke('artifacts.startAgent', {
      id: meta.id,
      projectId: input.projectId,
      text,
      ...(input.attachments.length ? { attachments: [...input.attachments] } : {}),
    });
    // Show it at once (the Agent panel selects it); the agents.summary event brings the same summary.
    useAgents.getState().applySummary(agent);
    return { meta, agent, ...extra };
  } catch (err) {
    return { meta, agent: null, error: ipcErrorMessage(err), ...extra };
  }
}
