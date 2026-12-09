import { createHash } from 'node:crypto';
import { z } from 'zod';
import { OIDE_DIR, OIDE_FILES, oideFilePath, readSmallRegularBytes, writeOideFileText, type OideFileKind, type OideFileValue } from './oide-files.js';
import type { KvRepo } from './repos/misc.js';
import { pathKey } from './util.js';

/**
 * What oIDE itself wrote to a project's main-checkout settings files (`.oide/config.json`,
 * `permissions.json`, `techniques.json`): the sha-256 of the exact bytes, per project folder, in oIDE's own
 * database (`ui_state`, key `oide-files:written:<hash of the folder>`). Local landing (ADR 0038) lets such a
 * file be uncommitted in the main checkout only while its content still hashes to what oIDE wrote: a
 * person's edit, or a hand edit after oIDE's write, changes the hash and holds the queue (fail closed).
 *
 * `.oide/checks.json` and `extensions.json` are never recorded: a changed checks list always holds.
 */
export const OWN_OIDE_FILE_KINDS = ['config', 'permissions', 'techniques'] as const satisfies readonly OideFileKind[];
export type OwnOideFileKind = (typeof OWN_OIDE_FILE_KINDS)[number];

const isOwnKind = (k: OideFileKind): k is OwnOideFileKind => (OWN_OIDE_FILE_KINDS as readonly string[]).includes(k);

/** `.oide/config.json`: a settings file's path relative to the project folder, with `/`. */
export const oideFileRelPath = (kind: OideFileKind): string => `${OIDE_DIR}/${OIDE_FILES[kind].file}`;

const Sha = z.string().regex(/^[0-9a-f]{64}$/);
const Record_ = z.object({ files: z.record(z.string().max(64), Sha) });

const KEY_PREFIX = 'oide-files:written:';
const keyOf = (repo: string) => `${KEY_PREFIX}${createHash('sha256').update(pathKey(repo)).digest('hex').slice(0, 32)}`;

export const sha256 = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export class OideFilesWritten {
  constructor(private readonly kv: KvRepo) {}

  /** The recorded hashes of a project folder, by relative path (`.oide/config.json`). */
  records(repo: string): Record<string, string> {
    return { ...(this.kv.get(keyOf(repo), Record_)?.files ?? {}) };
  }

  /** Remember that oIDE wrote `bytes` to the `kind` file of `repo` (a rewrite replaces the record). */
  record(repo: string, kind: OideFileKind, bytes: string | Uint8Array): void {
    if (!isOwnKind(kind)) return;
    this.kv.set(keyOf(repo), { files: { ...this.records(repo), [oideFileRelPath(kind)]: sha256(bytes) } });
  }

  /** Whether `bytes` (a working-tree file's content) is exactly what oIDE last wrote to `relPath`. No record: false. */
  isOwn(repo: string, relPath: string, bytes: string | Uint8Array): boolean {
    const want = this.records(repo)[relPath];
    return want !== undefined && want === sha256(bytes);
  }

  /** The recorded settings files of `repo` whose current content is still exactly what oIDE wrote (relative paths). */
  async ownNow(repo: string): Promise<Set<string>> {
    const own = new Set<string>();
    for (const kind of OWN_OIDE_FILE_KINDS) {
      const rel = oideFileRelPath(kind);
      if (!(rel in this.records(repo))) continue;
      const bytes = await readSmallRegularBytes(oideFilePath(repo, kind)).catch(() => undefined);
      if (bytes && this.isOwn(repo, rel, bytes)) own.add(rel);
    }
    return own;
  }

  /** writeOideFile that records what it wrote: every oIDE write to a project's settings files goes through here. */
  async write<K extends OideFileKind>(repo: string, kind: K, value: z.input<(typeof OIDE_FILES)[K]['schema']>): Promise<OideFileValue<K>> {
    const r = await writeOideFileText(repo, kind, value);
    this.record(repo, kind, r.text);
    return r.value;
  }
}
