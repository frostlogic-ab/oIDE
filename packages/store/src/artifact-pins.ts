import { ArtifactPins as PinsSchema, type ArtifactPin } from '@oide/protocol';
import type { KvRepo } from './repos/misc.js';

/** `ui_state` key of an artifact's comment pins (Point and comment). */
export const artifactPinsKey = (artifactId: string) => `artifact-pins:${artifactId}`;

/**
 * An artifact's comment pins (screen-artifacts.md › Point and comment), in oIDE's own database so they
 * outlive a restart. Never in the artifact folder: a repo artifact travels by git, the pins are the
 * person's own working notes. `ArtifactStore.delete` drops them with the artifact.
 */
export class ArtifactPinsRepo {
  constructor(private readonly kv: KvRepo) {}

  /** The stored pins (none when nothing was stored or what was stored no longer parses). */
  get(artifactId: string): ArtifactPin[] {
    return this.kv.get(artifactPinsKey(artifactId), PinsSchema) ?? [];
  }

  /** Replace the pins (parsed first: at most 100, text limits as `ArtifactPin`). No pins: the key goes. */
  set(artifactId: string, pins: readonly ArtifactPin[]): void {
    const list = PinsSchema.parse(pins);
    if (list.length) this.kv.set(artifactPinsKey(artifactId), list);
    else this.kv.delete(artifactPinsKey(artifactId));
  }

  forget(artifactId: string): void {
    this.kv.delete(artifactPinsKey(artifactId));
  }
}
