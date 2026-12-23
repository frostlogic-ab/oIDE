// A stand-in `spannercg` that indexes: it writes `.spannercg/`, keeps the ids it "published", and logs every run.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ProjectInfo, StatusUpdate } from '@oide/extension-api';
import { createProjects } from '../dist/projects.js';
import { StandIn, standInContext } from './stand-in.test.helper.js';

/** What the next `index` runs do: `hang` starts a child and never ends; `silent` says it worked but publishes nothing. */
export type IndexMode = 'ok' | 'hang' | 'fail' | 'publish-fail' | 'silent' | 'json' | 'active-once';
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
const repos = JSON.parse(read('repos.json', '[]'));
const save = (r) => writeFileSync(at('repos.json'), JSON.stringify(r));
const fail = (text) => { console.error(text); rmSync(at('busy'), { force: true }); process.exit(1); };
if (args[0] === 'repos') { console.log(JSON.stringify(repos.map((repoId) => ({ repoId })))); process.exit(0); }
const env = process.env.SPANNERCG_REGISTRY_REPO_ID;
appendFileSync(at('runs.log'), JSON.stringify({ args: args.join(' '), cwd: process.cwd(), repoId: env, overlap: existsSync(at('busy')) }) + '\\n');
if (args[0] === 'drop-repo') { save(repos.filter((r) => r !== args[1])); process.exit(0); }
if (args[0] !== 'index') fail('unknown command ' + args[0]);
writeFileSync(at('busy'), '');
const mode = read('mode', 'ok');
const committed = existsSync('spannercg.json') ? JSON.parse(readFileSync('spannercg.json', 'utf8')).repoId : undefined;
const repoId = env ?? committed;
if (mode === 'active-once') { writeFileSync(at('mode'), 'ok'); fail('[ERR] Another indexing run is active on "' + repoId + '" (job 1, state PUSHING, heartbeat 3s ago)'); }
if (repoId && repos.includes(repoId)) fail('[ERR] "' + repoId + '" already has remote codebase knowledge (built from 07696f1db947).');
if (mode === 'fail') fail('\\u001b[31m[ERR]\\u001b[0m Failed to index: boom');
if (!args.includes('--no-local-state')) { mkdirSync('.spannercg', { recursive: true }); writeFileSync('.spannercg/spannercg.db', 'half'); }
if (mode === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  writeFileSync(at('pids'), JSON.stringify([process.pid, child.pid]));
  setInterval(() => {}, 1000);
} else {
  // Long enough that a second run beside it would be seen.
  await new Promise((r) => setTimeout(r, 100));
  if (mode === 'publish-fail') { console.log('|\\nx  Publishing failed: ECONNREFUSED\\n|\\n'); rmSync(at('busy')); process.exit(1); }
  if (!args.includes('--no-local-state')) writeFileSync('.spannercg/spannercg.db', 'whole');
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
    writeFileSync(path.join(this.s.dir, 'repos.json'), JSON.stringify(repoIds));
  }

  repos(): string[] {
    const file = path.join(this.s.dir, 'repos.json');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as string[]) : [];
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

  /** oIDE starts with the extension on for `list`. */
  start(list: ProjectInfo[]) {
    const c = standInContext(this.s.storagePath);
    c.projects.push(...list);
    const projects = createProjects(c.ctx, { env: this.s.env, lastRunWaitMs: 10 });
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
