#!/usr/bin/env node
// ADR helpers (ADR 0042). Numbers come from this script, never from reading the folder by hand:
// parallel branches used to pick the same "next" number and collide when both merged.
//
//   pnpm adr:new "<title>"     fetch origin/main, take the highest number on main, origin/main, every
//                              local branch and the working tree, plus one, and write the file
//   pnpm adr:check             duplicate numbers, headings, and every "ADR NNNN" reference in the docs
//                              (pnpm wiki:lint runs the same check)
import { readFileSync, readdirSync, existsSync, writeFileSync, statSync } from 'node:fs';
import { join, resolve, dirname, relative, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ADR_DIR = 'docs/adr';
export const ADR_FILE = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const ADR_HEADING = /^# ADR (\d{4}): \S/;

/**
 * Numbers taken twice before this check existed. They stay (renumbering would break every reference
 * and history); the list is frozen, so any new duplicate fails. Never add to it: renumber instead.
 */
export const GRANDFATHERED_DUPLICATES = {
  '0019': ['0019-language-servers-in-main-with-a-monaco-bridge.md', '0019-multiple-windows-one-profile.md'],
  '0022': ['0022-dark-toasts.md', '0022-kanban-boards.md'],
  '0023': ['0023-file-associations-and-loose-files.md', '0023-typescript-7-with-typescript-6-api-for-tools.md'],
};

/** The ADR number of a file name, or null for anything else in the folder. */
export function adrNumber(name) {
  const m = /^(\d{4})-/.exec(basename(name));
  return m ? Number(m[1]) : null;
}

/** The next free number given every list of file names seen (main, branches, working tree). */
export function nextNumber(...nameLists) {
  let max = 0;
  for (const names of nameLists) for (const n of names) max = Math.max(max, adrNumber(n) ?? 0);
  return max + 1;
}

export function slugify(title) {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .slice(0, 8)
    .join('-');
}

export function template(number, title, date) {
  const nnnn = String(number).padStart(4, '0');
  return `# ADR ${nnnn}: ${title}

- Status: accepted
- Date: ${date}
- Departs from: TODO (the part of the build brief this changes; ADRs it builds on, as "ADR NNNN")

## Context
TODO: the problem and the forces at play.

## Decision
TODO: what we do.

## Consequences
TODO: what follows, good and bad.
`;
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * ADR file names on every ref that may land: main, origin/main and the other local branches (an
 * agent's unmerged branch already holds its number). Abandoned branches only leave a gap, which is
 * harmless; a collision is not.
 */
export function namesOnRefs(cwd) {
  let refs;
  try {
    refs = git(cwd, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']).split('\n').filter(Boolean);
  } catch {
    return [];
  }
  const names = [];
  for (const ref of refs.filter((r) => r !== 'refs/remotes/origin/HEAD')) {
    try {
      names.push(...git(cwd, ['ls-tree', '--name-only', ref, `${ADR_DIR}/`]).split('\n').filter(Boolean).map((p) => basename(p)));
    } catch {}
  }
  return names;
}

/** Fetch origin's main so a number merged a minute ago counts. Offline is a warning, not a failure. */
export function fetchMain(cwd) {
  try {
    git(cwd, ['fetch', '--quiet', 'origin', 'main']);
    return true;
  } catch (err) {
    console.warn(`adr: could not fetch origin/main (${String(err.message ?? err).split('\n')[0]}); using the refs already here.`);
    return false;
  }
}

/** Create the ADR file; returns its path. Exclusive create, so two runs in one tree never share a number. */
export function createAdr({ cwd = repoRoot, title, date = new Date().toISOString().slice(0, 10), fetch = true }) {
  if (!title || !title.trim()) throw new Error('usage: pnpm adr:new "<title>"');
  if (fetch) fetchMain(cwd);
  const dir = join(cwd, ADR_DIR);
  const slug = slugify(title) || 'decision';
  for (let n = nextNumber(namesOnRefs(cwd), existsSync(dir) ? readdirSync(dir) : []); ; n++) {
    const file = join(dir, `${String(n).padStart(4, '0')}-${slug}.md`);
    try {
      writeFileSync(file, template(n, title.trim(), date), { flag: 'wx' });
      return file;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}

function markdownFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) markdownFiles(p, out);
    else if (entry.endsWith('.md')) out.push(p);
  }
  return out;
}

/**
 * Problems with docs/adr and the references to it:
 * - every file is NNNN-<slug>.md and starts with "# ADR NNNN: <title>" with the same number;
 * - no two files share a number (except the frozen GRANDFATHERED_DUPLICATES);
 * - every "ADR NNNN" in docs/ and CLAUDE.md names an existing ADR;
 * - a link written "[ADR NNNN…](…/adr/MMMM-….md)" points at a file of that number, and the file exists.
 */
export function checkAdrs(root = repoRoot) {
  const problems = [];
  const dir = join(root, ADR_DIR);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')) : [];
  const byNumber = new Map();
  for (const f of files) {
    if (!ADR_FILE.test(f)) {
      problems.push(`${ADR_DIR}/${f}: file name must be NNNN-<lowercase-slug>.md (create ADRs with pnpm adr:new "<title>")`);
      continue;
    }
    const nnnn = f.slice(0, 4);
    byNumber.set(nnnn, [...(byNumber.get(nnnn) ?? []), f]);
    const first = readFileSync(join(dir, f), 'utf8').split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
    const h = ADR_HEADING.exec(first);
    if (!h) problems.push(`${ADR_DIR}/${f}: the first line must read "# ADR ${nnnn}: <title>"`);
    else if (h[1] !== nnnn) problems.push(`${ADR_DIR}/${f}: heading says ADR ${h[1]} but the file is ${nnnn}`);
  }
  for (const [nnnn, names] of byNumber) {
    if (names.length < 2) continue;
    const allowed = GRANDFATHERED_DUPLICATES[nnnn];
    if (allowed && names.length === allowed.length && names.every((n) => allowed.includes(n))) continue;
    problems.push(`${ADR_DIR}: number ${nnnn} is used by ${names.join(' and ')}; renumber the newer one with pnpm adr:new and fix its references`);
  }

  const docs = [...markdownFiles(join(root, 'docs')), join(root, 'CLAUDE.md')].filter((p) => existsSync(p));
  for (const file of docs) {
    const rel = relative(root, file).replaceAll('\\', '/');
    if (rel.startsWith('docs/wiki/raw/')) continue; // immutable sources
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      const at = `${rel}:${i + 1}`;
      for (const m of line.matchAll(/\bADRs? (\d{4})\b/g)) {
        if (!byNumber.has(m[1])) problems.push(`${at}: ADR ${m[1]} does not exist in ${ADR_DIR}/`);
      }
      for (const m of line.matchAll(/\[([^\]]*)\]\(([^)\s#]+\.md)(#[^)]*)?\)/g)) {
        const [, text, target] = m;
        // A URL to the repo (the docs site links GitHub) must still name a file that exists here.
        const isUrl = /^[a-z]+:/i.test(target);
        const local = isUrl ? join(dir, basename(target)) : resolve(dirname(file), decodeURIComponent(target));
        if (isUrl ? !/\/docs\/adr\/[^/]+$/.test(target) : dirname(local) !== dir) continue;
        if (!existsSync(local)) problems.push(`${at}: link to ${target}, which does not exist`);
        const linked = basename(target).slice(0, 4);
        const said = /^ADR (\d{4})\b/.exec(text);
        if (said && said[1] !== linked) problems.push(`${at}: link says ADR ${said[1]} but points at ${basename(target)}`);
      }
    });
  }
  return problems;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'new') {
    try {
      const file = createAdr({ title: rest.join(' ') });
      console.log(relative(process.cwd(), file));
    } catch (err) {
      console.error(err.message);
      process.exit(2);
    }
  } else if (cmd === 'check') {
    const problems = checkAdrs();
    if (problems.length) {
      console.log(problems.join('\n'));
      console.log(`\n${problems.length} ADR problem(s).`);
      process.exit(1);
    }
    console.log('adr: ok');
  } else {
    console.error('usage: pnpm adr:new "<title>" | node tools/adr.mjs check');
    process.exit(2);
  }
}
