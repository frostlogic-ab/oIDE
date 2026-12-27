import { constants as fsConstants, existsSync } from 'node:fs';
import { lstat, mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { z } from 'zod';
import { ProjectChecks, ProjectConfig, ProjectExtensions, ProjectPermissions, ProjectTechniques } from '@oide/protocol';
import { renameReplacing } from './util.js';

/**
 * `<repo>/.oide/{config,permissions,techniques,extensions,checks}.json`: project settings a team shares
 * through git. Each file carries `version` and has a JSON Schema in `packages/protocol/schemas/`.
 * Reads never throw: a missing file gives defaults, an invalid one gives defaults plus errors.
 */

export const OIDE_DIR = '.oide';

/** Project settings files larger than this are refused (they are small JSON documents). */
const MAX_OIDE_FILE_BYTES = 1024 * 1024;

export const OIDE_FILES = {
  config: { file: 'config.json', schema: ProjectConfig, title: 'oIDE project config' },
  permissions: { file: 'permissions.json', schema: ProjectPermissions, title: 'oIDE project permissions' },
  techniques: { file: 'techniques.json', schema: ProjectTechniques, title: 'oIDE project techniques' },
  extensions: { file: 'extensions.json', schema: ProjectExtensions, title: 'oIDE project extensions' },
  /** Measured checks (ADR 0033): read from the main checkout only, run only once a person accepted them. */
  checks: { file: 'checks.json', schema: ProjectChecks, title: 'oIDE project checks' },
} as const;

export type OideFileKind = keyof typeof OIDE_FILES;
export type OideFileValue<K extends OideFileKind> = z.output<(typeof OIDE_FILES)[K]['schema']>;

export interface OideFileRead<T> {
  value: T;
  exists: boolean;
  /** Human-readable problems ("permissions.json: allow.0: expected string"). Empty when fine. */
  errors: string[];
}

export function oideFilePath(repo: string, kind: OideFileKind): string {
  return join(repo, OIDE_DIR, OIDE_FILES[kind].file);
}

function defaults<K extends OideFileKind>(kind: K): OideFileValue<K> {
  return OIDE_FILES[kind].schema.parse({}) as OideFileValue<K>;
}

/**
 * Read a small regular file the repo controls, checked on the open handle itself (no race between
 * a check and the read). Opened non-blocking so a FIFO cannot hang the open; at most `max` bytes
 * are ever read, even if the file grows after the check.
 */
async function readSmallRegularFile(p: string, max = MAX_OIDE_FILE_BYTES): Promise<string> {
  return (await readSmallRegularBytes(p, max)).toString('utf8');
}

/** The bytes of a small regular file (readSmallRegularFile without decoding). */
export async function readSmallRegularBytes(p: string, max = MAX_OIDE_FILE_BYTES): Promise<Buffer> {
  const fh = await open(p, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error('not a regular file');
    if (st.size > max) throw new Error(`larger than ${max / 1024} KB`);
    const buf = Buffer.alloc(max + 1);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n > max) throw new Error(`larger than ${max / 1024} KB`);
    return buf.subarray(0, n);
  } finally {
    await fh.close();
  }
}

function stripBom(s: string): string {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

export function parseOideFile<K extends OideFileKind>(kind: K, text: string): OideFileRead<OideFileValue<K>> {
  const { file, schema } = OIDE_FILES[kind];
  let json: unknown;
  try {
    json = JSON.parse(stripBom(text));
  } catch (e) {
    return { value: defaults(kind), exists: true, errors: [`${file}: invalid JSON: ${(e as Error).message}`] };
  }
  if (json && typeof json === 'object' && 'version' in json && (json as { version: unknown }).version !== 1) {
    return { value: defaults(kind), exists: true, errors: [`${file}: unsupported version ${JSON.stringify((json as { version: unknown }).version)} (this oIDE reads version 1)`] };
  }
  const r = schema.safeParse(json);
  if (!r.success) {
    const errors = r.error.issues.map((i) => `${file}: ${i.path.join('.') || '(root)'}: ${i.message}`);
    return { value: defaults(kind), exists: true, errors };
  }
  let value = r.data as OideFileValue<K>;
  if (kind === 'techniques') {
    // Techniques read from a project are project-scoped and never "built in".
    const t = value as OideFileValue<'techniques'>;
    value = { ...t, techniques: t.techniques.map((x) => ({ ...x, scope: 'project' as const, builtIn: false })) } as OideFileValue<K>;
  }
  return { value, exists: true, errors: [] };
}

export async function readOideFile<K extends OideFileKind>(repo: string, kind: K): Promise<OideFileRead<OideFileValue<K>>> {
  const p = oideFilePath(repo, kind);
  let text: string;
  try {
    // The repo controls this path: a FIFO, a device or a huge file must not hang or exhaust main.
    text = await readSmallRegularFile(p);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { value: defaults(kind), exists: false, errors: [] };
    return { value: defaults(kind), exists: existsSync(p), errors: [`${OIDE_FILES[kind].file}: ${(e as Error).message}`] };
  }
  return parseOideFile(kind, text);
}

/**
 * Validate, then write pretty JSON (with `version`) atomically. A `$schema` key already in the file is kept, and in
 * `config.json` so is every key this version does not know (a newer oIDE's): saving one setting never drops another.
 */
export async function writeOideFile<K extends OideFileKind>(repo: string, kind: K, value: z.input<(typeof OIDE_FILES)[K]['schema']>): Promise<OideFileValue<K>> {
  return (await writeOideFileText(repo, kind, value)).value;
}

/** writeOideFile, also giving the exact text written (OideFilesWritten records its hash). */
export async function writeOideFileText<K extends OideFileKind>(
  repo: string,
  kind: K,
  value: z.input<(typeof OIDE_FILES)[K]['schema']>,
): Promise<{ value: OideFileValue<K>; text: string }> {
  const { schema } = OIDE_FILES[kind];
  const parsed = schema.parse(value) as OideFileValue<K>;
  const dir = join(repo, OIDE_DIR);
  // A cloned repo may commit `.oide` as a link to a folder elsewhere: never write through it.
  const dirStat = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  });
  if (dirStat && !dirStat.isDirectory()) throw new Error(`${OIDE_DIR} is not a folder (a link or a file); oIDE will not write project settings through it`);
  await mkdir(dir, { recursive: true });
  const p = oideFilePath(repo, kind);
  let before: Record<string, unknown> = {};
  try {
    // Same limits as readOideFile: the file being replaced may be a FIFO or a huge file.
    const json: unknown = JSON.parse(stripBom(await readSmallRegularFile(p)));
    if (json && typeof json === 'object' && !Array.isArray(json)) before = json as Record<string, unknown>;
  } catch {
    // Missing or unreadable: nothing to keep.
  }
  const { $schema: schemaRef, ...rest } = before;
  const unknown = kind === 'config' ? Object.fromEntries(Object.entries(rest).filter(([k]) => !Object.hasOwn(schema.shape, k))) : {};
  const body = { ...(typeof schemaRef === 'string' ? { $schema: schemaRef } : {}), ...(parsed as object), ...unknown };
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  const text = JSON.stringify(body, null, 2) + '\n';
  await writeFile(tmp, text, 'utf8');
  await renameReplacing(tmp, p);
  return { value: parsed, text };
}

export interface OideFiles {
  config: ProjectConfig;
  permissions: ProjectPermissions;
  techniques: ProjectTechniques;
  extensions: ProjectExtensions;
  checks: ProjectChecks;
  errors: string[];
}

export async function readAllOideFiles(repo: string): Promise<OideFiles> {
  const [config, permissions, techniques, extensions, checks] = await Promise.all([
    readOideFile(repo, 'config'),
    readOideFile(repo, 'permissions'),
    readOideFile(repo, 'techniques'),
    readOideFile(repo, 'extensions'),
    readOideFile(repo, 'checks'),
  ]);
  return {
    config: config.value,
    permissions: permissions.value,
    techniques: techniques.value,
    extensions: extensions.value,
    checks: checks.value,
    errors: [...config.errors, ...permissions.errors, ...techniques.errors, ...extensions.errors, ...checks.errors],
  };
}
