/**
 * New artifact › Import › Files, in web mode: files of the phone or computer the browser runs on. Main cannot read them
 * by path, so the page reads them and sends them with `artifacts.importFiles` (`uploads`). What cannot go is refused
 * here with its reason; main checks every name and size again.
 */
import { ARTIFACT_LIMITS, ARTIFACT_UPLOAD_LIMITS, isSafeArtifactPath } from '@oide/protocol';
import { blobBase64, formatSize } from '../../lib/attachments';

export interface DeviceFile {
  name: string;
  size: number;
  dataBase64: string;
}

const mb = (bytes: number) => `${bytes / (1024 * 1024)} MB`;

/** Reads picked files. `chosen`: the names and device files the import already has. */
export async function readDeviceFiles(files: readonly File[], chosen: { names: readonly string[]; device: readonly DeviceFile[] }): Promise<{ files: DeviceFile[]; problems: string[] }> {
  const names = new Set(chosen.names.map((n) => n.toLowerCase()));
  let total = chosen.device.reduce((n, f) => n + f.size, 0);
  const out: DeviceFile[] = [];
  const problems: string[] = [];
  for (const f of files) {
    if (!isSafeArtifactPath(f.name) || f.name.includes('/')) problems.push(`${f.name || 'A file'}: not a name a file can have in an artifact. Rename it first.`);
    else if (names.has(f.name.toLowerCase())) problems.push(`${f.name}: a file with this name is already chosen.`);
    else if (names.size >= ARTIFACT_LIMITS.files) problems.push(`${f.name}: an artifact can have at most ${ARTIFACT_LIMITS.files} files.`);
    else if (f.size > ARTIFACT_LIMITS.fileBytes) problems.push(`${f.name}: files can be at most ${mb(ARTIFACT_LIMITS.fileBytes)} (this one is ${formatSize(f.size)}).`);
    else if (total + f.size > ARTIFACT_UPLOAD_LIMITS.totalBytes) problems.push(`${f.name}: files from this device can be at most ${mb(ARTIFACT_UPLOAD_LIMITS.totalBytes)} together.`);
    else {
      try {
        out.push({ name: f.name, size: f.size, dataBase64: await blobBase64(f) });
        names.add(f.name.toLowerCase());
        total += f.size;
      } catch {
        problems.push(`${f.name}: could not be read. Choose it again.`);
      }
    }
  }
  return { files: out, problems };
}
