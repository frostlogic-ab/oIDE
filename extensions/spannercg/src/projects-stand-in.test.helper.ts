// A stand-in `spannercg` that indexes: it writes `.spannercg/`, keeps the ids it "published", and logs every run.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ProjectInfo, StatusUpdate } from '@oide/extension-api';
import { createProjects } from '../dist/projects.js';
import { StandIn, standInContext } from './stand-in.test.helper.js';

/** What the next `index` runs do: `hang` starts a child and never ends; `silent` says it worked but publishes nothing, `no-index` leaves no index; after `unconfirmed` the database cannot be read. */
export type IndexMode = 'ok' | 'no-index' | 'unconfirmed' | 'hang' | 'fail' | 'publish-fail' | 'silent' | 'json' | 'active-once' | SyncMode;
/** What the next `sync` runs do: fail, hold until `release()`, or bring only the local index up to date because the database is down or refuses. */
export type SyncMode = 'sync-fail' | 'sync-hold' | 'sync-unreached' | 'sync-refused' | 'sync-too-large';
/** oIDE's own Spanner Omni, which spannercg is connected to until the test says otherwise. */
export const LOCAL = { kind: 'local', endpoint: 'localhost:15010', registryDatabase: 'codegraph-registry' } as const;

export interface Run {
  args: string;
  cwd: string;
  repoId?: string;
  /** Another run that had not ended when this one started. */
  overlap: boolean;
}

const CLI = `
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
const dir = process.argv[2];
const args = process.argv.slice(3);
const at = (f) => path.join(dir, f);
const read = (f, otherwise) => (existsSync(at(f)) ? readFileSync(at(f), 'utf8') : otherwise);
// Like upstream: the environment first, then what this computer is connected to right now.
const target = process.env.SPANNERCG_SPANNER_BACKEND === 'omni' ? process.env.SPANNERCG_SPANNER_ENDPOINT : read('connection', 'localhost:15010');
const databases = JSON.parse(read('repos.json', '{}'));
const repos = databases[target] ?? [];
const save = (r) => writeFileSync(at('repos.json'), JSON.stringify({ ...databases, [target]: r }));
const fail = (text) => { console.error(text); rmSync(at('busy'), { force: true }); process.exit(1); };
if (args[0] === 'repos' && existsSync(at('unreadable'))) fail('[ERR] repos failed: ECONNREFUSED');
if (args[0] === 'repos') { console.log(JSON.stringify(repos.map((repoId) => ({ repoId })))); process.exit(0); }
const env = process.env.SPANNERCG_REGISTRY_REPO_ID;
appendFileSync(at('runs.log'), JSON.stringify({ args: args.join(' '), cwd: process.cwd(), repoId: env, overlap: existsSync(at('busy')) }) + '\\n');
if (args[0] === 'drop-repo') { save(repos.filter((r) => r !== args[1])); process.exit(0); }
if (args[0] === 'sync') {
  if (!existsSync('.spannercg')) fail('[ERR] SpannerCG not initialized in ' + process.cwd());
  const code = existsSync('code.ts') ? readFileSync('code.ts', 'utf8') : '';
  let how = read('mode', 'ok');
  writeFileSync(at('busy'), '');
  while (how === 'sync-hold' && !existsSync(at('release'))) await new Promise((r) => setTimeout(r, 10));
  how = read('mode', 'ok');
  if (how === 'sync-fail') fail('[ERR] Failed to sync: database is locked');
  writeFileSync('.spannercg/spannercg.db', code);
  if (env) {
    const why = how === 'sync-unreached' ? 'Could not connect to local Spanner Omni (omni @ ' + target + ') (ECONNREFUSED).' : how === 'sync-refused' ? 'PERMISSION_DENIED' : how === 'sync-too-large' ? '9 FAILED_PRECONDITION: New value exceeds the maximum size limit for this column in this database: project_metadata.value, size: 2645081, limit: 2621440.' : undefined;
    if (!why) writeFileSync(at('graph.json'), JSON.stringify({ target, repoId: env, code }));
    console.log(why ? '!  Could not update the remote codebase knowledge (your local copy is fine): ' + why : '*  Remote codebase knowledge: updated 1 file (3 unchanged) in 1ms');
  }
  rmSync(at('busy'), { force: true });
  process.exit(0);
}
if (args[0] !== 'index') fail('unknown command ' + args[0]);
writeFileSync(at('busy'), '');
const mode = read('mode', 'ok');
const committed = existsSync('spannercg.json') ? JSON.parse(readFileSync('spannercg.json', 'utf8')).repoId : undefined;
const repoId = env ?? committed;
if (mode === 'active-once') { writeFileSync(at('mode'), 'ok'); fail('[ERR] Another indexing run is active on "' + repoId + '" (job 1, state PUSHING, heartbeat 3s ago)'); }
if (repoId && repos.includes(repoId)) fail('[ERR] "' + repoId + '" already has remote codebase knowledge (built from 07696f1db947).');
if (mode === 'fail') fail('\\u001b[31m[ERR]\\u001b[0m Failed to index: boom');
if (mode !== 'no-index' && !args.includes('--no-local-state')) { mkdirSync('.spannercg', { recursive: true }); writeFileSync('.spannercg/spannercg.db', 'half'); }
if (mode === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  writeFileSync(at('pids'), JSON.stringify([process.pid, child.pid]));
  setInterval(() => {}, 1000);
} else {
  // Long enough that a second run beside it would be seen.
  await new Promise((r) => setTimeout(r, 100));
  if (mode === 'publish-fail') { console.log('|\\nx  Publishing failed: ECONNREFUSED\\n|\\n'); rmSync(at('busy')); process.exit(1); }
  if (mode !== 'no-index' && !args.includes('--no-local-state')) writeFileSync('.spannercg/spannercg.db', 'whole');
  if (mode === 'unconfirmed') writeFileSync(at('unreadable'), '');
  if (mode === 'json') writeFileSync('spannercg.json', '{"exclude":[]}');
  if (repoId && mode !== 'silent') save([...repos, repoId]);
  rmSync(at('busy'));
}
`;

/** A computer with projects, on which oIDE can start more than once. */
export class Projects {
  readonly s = new StandIn();
  readonly program: string;
  private readonly running: ReturnType<typeof createProjects>[] = [];

  constructor() {
    writeFileSync(path.join(this.s.dir, 'cli.mjs'), CLI);
    const args = `"${path.join(this.s.dir, 'cli.mjs')}" "${this.s.dir}"`;
    this.program = this.s.program('spannercg', `"${process.execPath}" ${args} %*`, `exec "${process.execPath}" ${args} "$@"`);
  }

  project(name: string, over: Partial<ProjectInfo> = {}): ProjectInfo {
    const dir = path.join(this.s.dir, 'code', name);
    mkdirSync(dir, { recursive: true });
    return { id: `id-${name}`, name, path: dir, trusted: true, ...over };
  }

  mode(mode: IndexMode): void {
    writeFileSync(path.join(this.s.dir, 'mode'), mode);
  }

  publish(...repoIds: string[]): void {
    writeFileSync(path.join(this.s.dir, 'repos.json'), JSON.stringify({ [LOCAL.endpoint]: repoIds }));
  }

  /** What each database has, by address. */
  databases(): Record<string, string[]> {
    const file = path.join(this.s.dir, 'repos.json');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, string[]>) : {};
  }

  /** What oIDE's own database has. */
  repos(): string[] {
    return this.databases()[LOCAL.endpoint] ?? [];
  }

  /** The person connects spannercg to something else in a terminal: `spannercg connect`. */
  connect(target: string): void {
    writeFileSync(path.join(this.s.dir, 'connection'), target);
  }

  /** The real git on the stand-in PATH, and a repo in the project. */
  git(p: ProjectInfo): (...args: string[]) => string {
    const real = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]!;
    this.s.program('git', `"${real}" %*`, `exec "${real}" "$@"`);
    const git = (...args: string[]) => spawnSync('git', args, { cwd: p.path, encoding: 'utf8' }).stdout;
    git('init', '-q');
    return git;
  }

  /** Let a `sync-hold` run go on; it ends as the mode says then. */
  release(): void {
    writeFileSync(path.join(this.s.dir, 'release'), '');
  }

  /** What the last sync sent to a database. */
  graph(): { target: string; repoId: string; code: string } | undefined {
    const file = path.join(this.s.dir, 'graph.json');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { target: string; repoId: string; code: string }) : undefined;
  }

  /** The database can be read again. */
  readable(): void {
    rmSync(path.join(this.s.dir, 'unreadable'));
  }

  /** The runs so far that work on a project. */
  runs(): Run[] {
    const log = path.join(this.s.dir, 'runs.log');
    return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Run) : [];
  }

  /** The hanging run and its child. */
  pids(): number[] {
    const file = path.join(this.s.dir, 'pids');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as number[]) : [];
  }

  /** oIDE starts with the extension on for `list`. Only `sync.test.ts` lets it sync by itself. */
  start(list: ProjectInfo[], { autoSync = false, ...opts }: Parameters<typeof createProjects>[1] & { autoSync?: boolean } = {}) {
    const c = standInContext(this.s.storagePath);
    c.settings.set('spannercg.autoSync', autoSync);
    c.projects.push(...list);
    const projects = createProjects(c.ctx, { env: this.s.env, lastRunWaitMs: 10, ...opts });
    this.running.push(projects);
    void projects.refresh();
    const change = (next: ProjectInfo[]) => {
      c.projects.splice(0, c.projects.length, ...next);
      return projects.changed([...next]);
    };
    const status = (p: ProjectInfo): StatusUpdate | undefined => c.projectStatus.get(p.id);
    return { ...c, projects, change, status };
  }

  dispose(): void {
    for (const p of this.running) p.dispose();
    this.s.dispose();
  }
}
