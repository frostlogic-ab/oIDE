import { z } from 'zod';

/**
 * The `package.json` rule of "Paths that always need a person" (ADR 0035, amendment 2026-12-02).
 *
 * A `package.json` change needs a person only when it can run code or weaken the checks that judge
 * it: a dependency or package-manager field, a lifecycle script, or a script the project's accepted
 * checks reach. A new script no check reaches passes. Pure (no Node APIs): main reads the texts.
 *
 * Security: every doubt fails towards "needs a person". Text that is not JSON, a reach that cannot be
 * followed (no accepted check list, names built at run time, another task runner) makes every changed
 * script count. Word splitting over-matches on purpose: a word that only looks like a script counts.
 */

/** Fields whose change runs package code at install time. */
export const PACKAGE_JSON_DEPENDENCY_FIELDS: readonly string[] = Object.freeze([
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'bundleDependencies',
  'bundledDependencies',
  'dependenciesMeta',
]);

/** Fields that change how the package manager installs or what lands on the scripts' PATH. */
export const PACKAGE_JSON_MANAGER_FIELDS: readonly string[] = Object.freeze([
  'pnpm',
  'overrides',
  'resolutions',
  'packageManager',
  'workspaces',
  'bin',
  'wireit',
]);

/** Scripts npm or pnpm runs on their own (besides every `pre*` and `post*`), lower case. */
const LIFECYCLE = new Set([
  'install',
  'prepare',
  'dependencies',
  'publish',
  'uninstall',
  'version',
  'shrinkwrap',
  'pnpm:devpreinstall',
]);

/** Task runners whose task graph oIDE does not read: a check that runs one reaches every script. */
const OPAQUE_RUNNERS = new Set(['nx', 'moon', 'rush', 'lage', 'ultra', 'wireit']);

/**
 * npm and pnpm commands that run a script without naming it (the `pre*`/`post*` and install-time
 * ones are lifecycle scripts, caught on their own). Exported so the docs and tests list the same set.
 */
export const IMPLICIT_SCRIPTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  // `npm test`'s short names.
  t: ['test'],
  tst: ['test'],
  // npm install-test / pnpm install-test: install, then `test`.
  it: ['test'],
  'install-test': ['test'],
  // npm install-ci-test: clean install, then `test`.
  cit: ['test'],
  sit: ['test'],
  'clean-install-test': ['test'],
  'install-ci-test': ['test'],
  // npm restart: `restart`, or `stop` then `start` when there is none.
  restart: ['restart', 'stop', 'start'],
});

/** Bounds: a repo file is untrusted input. Past one, the reach is unknown (never cut short). */
export const PACKAGE_JSON_LIMITS = { name: 200, words: 20_000, scripts: 20_000 } as const;

/** Thrown when input passes a limit: the reach is then unknown, so every changed script counts. */
class ReachTooLarge extends Error {}

export const PackageJsonReasonKind = z.enum([
  'unreadable',
  'check-script',
  'unknown-checks',
  'lifecycle',
  'dependencies',
  'package-manager',
]);
export type PackageJsonReasonKind = z.infer<typeof PackageJsonReasonKind>;

/** Why a `package.json` change needs a person (on `HumanPathMatch.why`). */
export const PackageJsonReason = z.object({
  kind: PackageJsonReasonKind,
  /** The field (`devDependencies`) or script (`test`) it is about. */
  name: z.string().max(PACKAGE_JSON_LIMITS.name).optional(),
  /** The check (its name in `.oide/checks.json`) whose command reaches the script. */
  check: z.string().max(PACKAGE_JSON_LIMITS.name).optional(),
});
export type PackageJsonReason = z.infer<typeof PackageJsonReason>;

/** A command from the accepted `.oide/checks.json`, with the name of its check. */
export interface CheckCommand {
  check: string;
  command: string;
}

/** The name the project's setup line (`.oide/config.json` `setup`) goes by in Review. */
export const SETUP_REACH_NAME = 'Setup';

/**
 * What the reach starts from: each accepted check's `command`, `rerunFiles.command` and `relatedFiles.command`, and the
 * project's setup line (main checkout). Setup runs unattended in every new worktree once the branch
 * lands, so a script it reaches is as sensitive as one a check reaches.
 */
export function reachCommands(checks: ReadonlyArray<{ name: string; command: string; rerunFiles?: { command: string } | undefined; relatedFiles?: { command: string } | undefined }>, setup: string | undefined): CheckCommand[] {
  const out: CheckCommand[] = [];
  for (const c of checks) {
    out.push({ check: c.name, command: c.command });
    if (c.rerunFiles) out.push({ check: c.name, command: c.rerunFiles.command });
    if (c.relatedFiles) out.push({ check: c.name, command: c.relatedFiles.command });
  }
  if (setup?.trim()) out.push({ check: SETUP_REACH_NAME, command: setup });
  return out;
}

/** One `package.json` the branch changed. `undefined` text: the file does not exist on that side. */
export interface PackageJsonChange {
  path: string;
  base: string | undefined;
  head: string | undefined;
  /** It could not be read (a link, too large, an I/O error): it needs a person. */
  unreadable?: boolean;
}

/**
 * The rest of the repo, for the reach: every unchanged `package.json` (a body there can call a script
 * the branch changed) and every `turbo.json`/`turbo.jsonc` (a task's `dependsOn` runs other scripts).
 * Undefined when oIDE could not read it all: then the reach is unknown.
 */
export interface PackageJsonContext {
  manifests: readonly string[];
  turbo: readonly string[];
}

/** Order of importance when one file has several reasons: the one Review shows. */
const ORDER: readonly PackageJsonReasonKind[] = [
  'unreadable',
  'check-script',
  'lifecycle',
  'dependencies',
  'package-manager',
  'unknown-checks',
];

/** The pattern a `package.json` match shows (never sent anywhere). */
export function packageJsonPattern(why: PackageJsonReason): string {
  return why.name ? `package.json "${why.name}"` : 'package.json';
}

// --------------------------------------------------------------------------------------- parse

type Manifest = { ok: true; obj: Record<string, unknown> | undefined } | { ok: false };

function parseManifest(text: string | undefined): Manifest {
  if (text === undefined) return { ok: true, obj: undefined };
  try {
    const j: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false };
    return { ok: true, obj: j as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'undefined';
}

const own = (o: Record<string, unknown> | undefined, k: string): unknown =>
  o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;

/** The `scripts` object, `{}` when absent, or undefined when it is there but not a plain object. */
function scriptsOf(o: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const s = own(o, 'scripts');
  if (s === undefined) return {};
  return s && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, unknown>) : undefined;
}

const cut = (s: string) =>
  s.length > PACKAGE_JSON_LIMITS.name ? `${s.slice(0, PACKAGE_JSON_LIMITS.name - 1)}…` : s;

/** True for a script npm or pnpm runs on its own (`pre*`, `post*`, `install`, `prepare`, ...). */
export function isLifecycleScript(name: string): boolean {
  const n = name.toLowerCase();
  return n.startsWith('pre') || n.startsWith('post') || LIFECYCLE.has(n);
}

// --------------------------------------------------------------------------------------- reach

/** A shell line that builds names at run time: `$VAR`, `$(...)`, a backtick, `%VAR%`. */
function isDynamic(line: string): boolean {
  return /[$`]/.test(line) || /%[^%\s]+%/.test(line);
}

/**
 * The words of a shell line that could name a script, lower case. Splits on blanks, quotes and shell
 * operators (and `=` and `,`, so `--filter=web` and `run-p a,b` give their parts); `npm:lint` (the
 * `concurrently` form) gives `lint` too; a command that runs a script without naming it gives that
 * script (`IMPLICIT_SCRIPTS`: `npm cit` gives `test`, `npm restart` gives `restart`, `stop`, `start`). Throws past
 * `PACKAGE_JSON_LIMITS.words` (callers treat that as a reach they cannot follow).
 */
export function commandWords(line: string): string[] {
  const out = new Set<string>();
  for (const raw of line.split(/[\s"'&|;()<>=,{}]+/)) {
    if (!raw) continue;
    const w = raw.toLowerCase();
    out.add(w);
    const colon = /^(npm|pnpm|yarn|bun):(.+)$/.exec(w);
    if (colon) out.add(colon[2]!);
    for (const n of Object.prototype.hasOwnProperty.call(IMPLICIT_SCRIPTS, w) ? IMPLICIT_SCRIPTS[w]! : []) out.add(n);
    if (out.size > PACKAGE_JSON_LIMITS.words) throw new ReachTooLarge();
  }
  return [...out];
}

/** `*` matches any run; no regex, so a word from a repo file cannot make this slow. */
function starMatch(pattern: string, s: string): boolean {
  let p = 0;
  let i = 0;
  let star = -1;
  let mark = 0;
  while (i < s.length) {
    if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = i;
    } else if (p < pattern.length && pattern[p] === s[i]) {
      p++;
      i++;
    } else if (star >= 0) {
      p = star + 1;
      i = ++mark;
    } else return false;
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

/** A turbo task name as a script name: `^build` and `web#build` give `build`. */
function turboTask(raw: string): string {
  let w = raw.toLowerCase();
  if (w.startsWith('^')) w = w.slice(1);
  const hash = w.lastIndexOf('#');
  return hash >= 0 ? w.slice(hash + 1) : w;
}

/**
 * The task graph of every `turbo.json`: task → the tasks it runs with it (`dependsOn`, `with`).
 * Undefined when one cannot be read as JSON (turbo also reads comments): then every string in the
 * files counts as a task turbo may run.
 */
function turboGraph(texts: readonly string[]): Map<string, string[]> | undefined {
  const graph = new Map<string, string[]>();
  for (const text of texts) {
    let j: unknown;
    try {
      j = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch {
      return undefined;
    }
    const root = j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : undefined;
    const tasks = own(root, 'tasks') ?? own(root, 'pipeline');
    if (tasks === undefined) continue;
    if (!tasks || typeof tasks !== 'object' || Array.isArray(tasks)) return undefined;
    for (const [name, def] of Object.entries(tasks as Record<string, unknown>)) {
      const t = turboTask(name);
      const list = graph.get(t) ?? [];
      const d = def && typeof def === 'object' && !Array.isArray(def) ? (def as Record<string, unknown>) : {};
      for (const field of ['dependsOn', 'with']) {
        const v = own(d, field);
        if (v === undefined) continue;
        if (!Array.isArray(v)) return undefined;
        for (const x of v) if (typeof x === 'string') list.push(turboTask(x));
      }
      graph.set(t, list);
    }
  }
  return graph;
}

/** Every quoted string of the `turbo.json` files, as task names (the fallback of `turboGraph`). */
function turboStrings(texts: readonly string[]): string[] {
  const out: string[] = [];
  for (const text of texts) {
    for (const m of text.matchAll(/"((?:[^"\\\n]|\\.){1,200})"/g)) {
      out.push(turboTask(m[1]!));
      if (out.length > PACKAGE_JSON_LIMITS.words) throw new ReachTooLarge();
    }
  }
  return out;
}

/** The tasks turbo runs for `words` (each with what it depends on, transitively). */
function turboRuns(words: readonly string[], turbo: readonly string[]): string[] {
  const graph = turboGraph(turbo);
  if (!graph) return turboStrings(turbo);
  const out = new Set<string>();
  const queue = [...words];
  while (queue.length) {
    const w = queue.shift()!;
    if (out.has(w)) continue;
    out.add(w);
    if (out.size > PACKAGE_JSON_LIMITS.words) throw new ReachTooLarge();
    queue.push(...(graph.get(w) ?? []));
  }
  return [...out];
}

/**
 * Which scripts the checks reach: script name (lower case) → the check that reaches it. `unknown`:
 * the reach cannot be followed (every changed script counts), with the check that made it so, or
 * `''` when no one check did (no accepted list, the rest of the repo unread).
 */
export interface CheckReach {
  reached: Map<string, string>;
  unknown: string | undefined;
}

/**
 * Follow each check's command through the scripts of every manifest (`bodies`: script name, lower
 * case → every body that name has anywhere in the repo, before or after the change).
 */
export function checkReach(
  checks: readonly CheckCommand[],
  bodies: ReadonlyMap<string, readonly string[]>,
  turbo: readonly string[],
): CheckReach {
  const reached = new Map<string, string>();
  const names = [...bodies.keys()];
  let unknown: string | undefined;
  let current = '';
  try {
    follow();
  } catch (err) {
    if (!(err instanceof ReachTooLarge)) throw err;
    // Too much to follow: never a partial answer.
    return { reached: new Map(), unknown: current };
  }
  return { reached, unknown };

  function follow(): void {
    for (const c of checks) {
      current = c.check;
      const seen = new Set<string>();
      const queue: string[] = [c.command];
      while (queue.length && unknown === undefined) {
        const line = queue.shift()!;
        if (isDynamic(line)) {
          unknown = c.check;
          break;
        }
        const words = commandWords(line);
        if (
          words.some((w) => OPAQUE_RUNNERS.has(w) || (w.length > 2 && w.startsWith('/') && w.endsWith('/')))
        ) {
          unknown = c.check;
          break;
        }
        // `turbo run typecheck`: typecheck and whatever turbo.json makes it depend on (`^build`).
        const more = words.includes('turbo') ? turboRuns(words, turbo) : words;
        for (const w of more) {
          const hits = w.includes('*') ? names.filter((n) => starMatch(w, n)) : bodies.has(w) ? [w] : [];
          for (const n of hits) {
            if (seen.has(n)) continue;
            seen.add(n);
            if (!reached.has(n)) reached.set(n, c.check);
            for (const b of bodies.get(n) ?? []) queue.push(b);
          }
        }
      }
      if (unknown !== undefined) break;
    }
  }
}

// ------------------------------------------------------------------------------------ findings

/** Add a manifest's scripts to `bodies` (name lower case → bodies); throws `ReachTooLarge` past the limit. */
function addBodies(bodies: Map<string, string[]>, scripts: Record<string, unknown> | undefined): void {
  if (!scripts) return;
  for (const [k, v] of Object.entries(scripts)) {
    const n = k.toLowerCase();
    const list = bodies.get(n) ?? [];
    if (typeof v === 'string' && !list.includes(v)) list.push(v);
    bodies.set(n, list);
    if (bodies.size > PACKAGE_JSON_LIMITS.scripts) throw new ReachTooLarge();
  }
}

/**
 * Why each changed `package.json` needs a person, or nothing for one that does not. `checks`: the
 * commands of the accepted `.oide/checks.json` (undefined when there is no accepted list: every
 * changed script counts). `context`: the rest of the repo (undefined: the reach is unknown).
 */
export function packageJsonFindings(
  changes: readonly PackageJsonChange[],
  checks: readonly CheckCommand[] | undefined,
  context: PackageJsonContext | undefined,
): Array<{ path: string; why: PackageJsonReason }> {
  const parsed = changes.map((c) => ({ c, base: parseManifest(c.base), head: parseManifest(c.head) }));

  // Every script body in the repo, before and after, for the reach. An unchanged manifest that is not
  // JSON, or more scripts than the limit: the reach is unknown rather than followed through part of it.
  const bodies = new Map<string, string[]>();
  let complete = true;
  try {
    for (const p of parsed) {
      if (p.base.ok) addBodies(bodies, scriptsOf(p.base.obj));
      if (p.head.ok) addBodies(bodies, scriptsOf(p.head.obj));
    }
    for (const text of context?.manifests ?? []) {
      const m = parseManifest(text);
      if (!m.ok) complete = false;
      else addBodies(bodies, scriptsOf(m.obj));
    }
  } catch (err) {
    if (!(err instanceof ReachTooLarge)) throw err;
    complete = false;
  }
  // No accepted list, or the rest of the repo could not be read: the reach is unknown ('' = no one check).
  let reach: CheckReach;
  if (checks && !checks.length) reach = { reached: new Map(), unknown: undefined };
  else if (!checks || !context || !complete) reach = { reached: new Map(), unknown: '' };
  else reach = checkReach(checks, bodies, context.turbo);

  const out: Array<{ path: string; why: PackageJsonReason }> = [];
  for (const { c, base, head } of parsed) {
    const reasons: PackageJsonReason[] = [];
    if (c.unreadable || !base.ok || !head.ok) reasons.push({ kind: 'unreadable' });
    else {
      const a = base.obj;
      const b = head.obj;
      for (const f of PACKAGE_JSON_DEPENDENCY_FIELDS)
        if (canonical(own(a, f)) !== canonical(own(b, f))) reasons.push({ kind: 'dependencies', name: f });
      for (const f of PACKAGE_JSON_MANAGER_FIELDS)
        if (canonical(own(a, f)) !== canonical(own(b, f))) reasons.push({ kind: 'package-manager', name: f });
      const sa = scriptsOf(a);
      const sb = scriptsOf(b);
      if (!sa || !sb) {
        if (canonical(own(a, 'scripts')) !== canonical(own(b, 'scripts')))
          reasons.push({ kind: 'unreadable', name: 'scripts' });
      } else {
        const keys = new Set([...Object.keys(sa), ...Object.keys(sb)]);
        for (const k of keys) {
          if (canonical(own(sa, k)) === canonical(own(sb, k))) continue;
          const by = reach.reached.get(k.toLowerCase());
          if (by !== undefined) reasons.push({ kind: 'check-script', name: cut(k), check: cut(by) });
          else if (isLifecycleScript(k)) reasons.push({ kind: 'lifecycle', name: cut(k) });
          else if (reach.unknown !== undefined)
            reasons.push({
              kind: 'unknown-checks',
              name: cut(k),
              ...(reach.unknown ? { check: cut(reach.unknown) } : {}),
            });
        }
      }
    }
    if (!reasons.length) continue;
    reasons.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind));
    out.push({ path: c.path, why: reasons[0]! });
  }
  return out;
}
