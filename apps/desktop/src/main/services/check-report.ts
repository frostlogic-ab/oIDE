import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { PROJECT_CHECK_LIMITS, RERUN_FILES_PLACEHOLDER } from '@oide/protocol';

/**
 * Failing test files from a check's report (`rerunFiles.report`, wiki verification.md), so the gate can
 * rerun only those files. The report sits in the agent's worktree and is untrusted: it is read only
 * when it is a plain file inside the worktree (no symlink), and every file it names must be an
 * existing file inside the worktree with a plain path, because the paths go into a shell line.
 * Anything doubtful returns `undefined`, and the caller reruns the whole check instead.
 */

/** Reports larger than this are not read (a Vitest JSON report of a few thousand tests is a few MB). */
export const MAX_REPORT_BYTES = 32 * 1024 * 1024;

/** A path oIDE puts into a shell line: plain segments, nothing a shell (sh or cmd.exe) reads as syntax. */
const SAFE_FILE = /^[A-Za-z0-9_@+][A-Za-z0-9._@+-]*(?:\/[A-Za-z0-9._@+-]+)*$/;

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]!] = decodeXml(m[2] ?? m[3] ?? '');
  return out;
}

/** Vitest (or Jest) JSON: `testResults[]` with `name` (the file) and `status`. */
function fromJson(text: string): string[] | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  const results = (data as { testResults?: unknown } | null)?.testResults;
  if (!Array.isArray(results)) return undefined;
  const files: string[] = [];
  for (const r of results) {
    if (!r || typeof r !== 'object') return undefined;
    const { name, status, assertionResults } = r as { name?: unknown; status?: unknown; assertionResults?: unknown };
    if (typeof name !== 'string') return undefined;
    const failedAssertion = Array.isArray(assertionResults) && assertionResults.some((a) => (a as { status?: unknown } | null)?.status === 'failed');
    if (status === 'failed' || failedAssertion) files.push(name);
    else if (status !== 'passed' && status !== 'skipped' && status !== 'pending' && status !== 'todo') return undefined;
  }
  return files;
}

/**
 * JUnit XML: a `<testcase>` with a `<failure>` or `<error>` names its file (`file`, else `classname`);
 * a `<testsuite>` that counts failures or errors but has no such test case (a file that failed to load)
 * names its own (`file`, else `name`).
 */
function fromJunit(text: string): string[] | undefined {
  if (!/<testsuites?\b/.test(text)) return undefined;
  const files: string[] = [];
  const suites = text.split(/(?=<testsuite\b)/).filter((chunk) => chunk.startsWith('<testsuite') && !chunk.startsWith('<testsuites'));
  for (const chunk of suites) {
    const open = /^<testsuite\b[^>]*>/.exec(chunk)?.[0];
    if (!open) return undefined;
    const suite = attrs(open);
    let found = false;
    for (const m of chunk.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
      if (!/<(?:failure|error)\b/.test(m[2] ?? '')) continue;
      const a = attrs(m[1] ?? '');
      const file = a.file ?? a.classname ?? suite.file ?? suite.name;
      if (!file) return undefined;
      files.push(file);
      found = true;
    }
    const counted = Number(suite.failures ?? 0) + Number(suite.errors ?? 0);
    if (!Number.isFinite(counted)) return undefined;
    if (counted > 0 && !found) {
      const file = suite.file ?? suite.name;
      if (!file) return undefined;
      files.push(file);
    }
  }
  return files;
}

/** The failing files a report names, as written there; `undefined` when it is neither format. */
export function parseFailingFiles(text: string): string[] | undefined {
  const t = text.replace(/^\uFEFF/, '').trimStart();
  if (t.startsWith('{')) return fromJson(t);
  if (t.startsWith('<')) return fromJunit(t);
  return undefined;
}

function inside(root: string, p: string): string | undefined {
  const rel = relative(root, p);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  return rel.split(sep).join('/');
}

/** The report as text, when it is a plain file inside the worktree and not too large. */
export async function readReport(worktree: string, report: string): Promise<string | undefined> {
  try {
    const root = await realpath(worktree);
    const path = resolve(worktree, report);
    const l = await lstat(path);
    if (!l.isFile() || l.size > MAX_REPORT_BYTES) return undefined;
    if (!inside(root, await realpath(path))) return undefined;
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * The failing files as safe paths relative to the worktree (forward slashes, no duplicates), or
 * `undefined` when the whole check should run again instead: no failing file found, more than
 * `maxRerunFiles`, or any file that is not an existing plain file inside the worktree.
 */
export async function failingFiles(worktree: string, names: readonly string[]): Promise<string[] | undefined> {
  if (!names.length) return undefined;
  let root: string;
  try {
    root = await realpath(worktree);
  } catch {
    return undefined;
  }
  const out: string[] = [];
  for (const name of names) {
    if (!name || name.includes('\0')) return undefined;
    let real: string;
    try {
      real = await realpath(resolve(worktree, name));
      if (!(await stat(real)).isFile()) return undefined;
    } catch {
      return undefined;
    }
    const rel = inside(root, real);
    if (!rel || rel.length > PROJECT_CHECK_LIMITS.maxRerunFile || !SAFE_FILE.test(rel)) return undefined;
    if (!out.includes(rel)) out.push(rel);
    if (out.length > PROJECT_CHECK_LIMITS.maxRerunFiles) return undefined;
  }
  return out;
}

/** Read the report and return the failing files to rerun one by one, or `undefined` (rerun the whole check). */
export async function filesToRerun(worktree: string, report: string): Promise<string[] | undefined> {
  const text = await readReport(worktree, report);
  if (text === undefined) return undefined;
  const names = parseFailingFiles(text);
  return names ? failingFiles(worktree, names) : undefined;
}

/** `rerunFiles.command` for one file. */
export function rerunCommand(template: string, file: string): string {
  return template.split(RERUN_FILES_PLACEHOLDER).join(file);
}

/** At most this many changed files go into one `relatedFiles.command`, and its line at most this long; more runs the whole check. */
export const MAX_RELATED_FILES = 200;
export const MAX_RELATED_LINE = 6000;

/**
 * The changed files a `relatedFiles.command` (`template`) runs on, from `files` (repository-relative, `/`): those that still
 * exist as files in the worktree (a deleted one is dropped). Undefined, and the whole check runs, when none is left, more
 * than `MAX_RELATED_FILES`, any of them is not a plain path (it goes into a shell line), or the line would be too long
 * (cmd.exe takes about 8000 characters).
 */
export async function relatedFilesOf(worktree: string, files: readonly string[], template: string): Promise<string[] | undefined> {
  const out: string[] = [];
  for (const f of files) {
    if (!f || f.length > PROJECT_CHECK_LIMITS.maxRerunFile || !SAFE_FILE.test(f)) return undefined;
    try {
      if (!(await stat(resolve(worktree, f))).isFile()) continue;
    } catch {
      continue;
    }
    if (!out.includes(f)) out.push(f);
    if (out.length > MAX_RELATED_FILES) return undefined;
  }
  if (!out.length || relatedCommand(template, out).length > MAX_RELATED_LINE) return undefined;
  return out;
}

/** `relatedFiles.command` for these files, space-separated (plain paths: no quoting needed). */
export function relatedCommand(template: string, files: readonly string[]): string {
  return template.split(RERUN_FILES_PLACEHOLDER).join(files.join(' '));
}
