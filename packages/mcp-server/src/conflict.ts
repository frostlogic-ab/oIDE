/**
 * Thrown by an `ArtifactsBackend` write when the artifact has a version, after the one the agent last
 * saw, written by someone else (a person or another agent). `version` is that newer version and `by`
 * names its author in words the agent can repeat ("the user", "agent Fix login").
 */
export class ArtifactWriteConflict extends Error {
  readonly title: string;
  readonly version: number;
  readonly by: string;
  constructor(info: { title: string; version: number; by: string }) {
    super(artifactChangedMessage(info));
    this.name = 'ArtifactWriteConflict';
    this.title = info.title;
    this.version = info.version;
    this.by = info.by;
  }
}

/** What the agent is told when a whole write is refused because someone else wrote since it read. */
export function artifactChangedMessage(info: { title: string; version: number; by: string }): string {
  return `${info.title} changed since you read it (v${info.version}, by ${info.by}). Read it again with artifacts_read, then write. Nothing was written.`;
}
