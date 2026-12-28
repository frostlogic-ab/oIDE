import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProjectInfo, StatusUpdate } from '@oide/extension-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CANCEL_SIGN_IN, cloudEnv, cloudOf, CONNECT, connectArgs, explain, GCLOUD_URL, GET_GCLOUD, GUIDE, GUIDE_URL, isOffline, needsSignIn, PUBLISH, publishQuestion, sharedIds, SIGN_IN, targetFrom } from '../dist/cloud.js';
import { CHECK, REMOVE, USE } from '../dist/omni.js';
import { INDEX, repoIdFor, SYNC } from '../dist/projects.js';
import { errorText, programCommand, redact } from '../dist/spannercg.js';
import { ACCOUNT, ADDRESS, CloudComputer, type Google, TARGET, TOKEN } from './cloud-stand-in.test.helper.js';

const TIMEOUT = 60_000;
const soon = { timeout: 30_000, interval: 25 };
/** Long enough for a job that should not start to have started. */
const quiet = () => new Promise((r) => setTimeout(r, 500));

const computers: CloudComputer[] = [];
afterEach(() => {
  for (const pc of computers.splice(0)) pc.dispose();
  vi.unstubAllEnvs();
});
function computer(names: string[] = [], google: Partial<Google> = {}): CloudComputer {
  const pc = new CloudComputer(names, google);
  computers.push(pc);
  return pc;
}

type Oide = ReturnType<CloudComputer['oide']>;
/** The status says it, and the step that showed it has ended: a click before that changes nothing. */
const text = async (o: Oide, expected: string | RegExp) => {
  await vi.waitFor(() => expect(o.status()?.text).toMatch(expected), soon);
  await new Promise((r) => setTimeout(r, 150));
};
const commands = (s: StatusUpdate | undefined) => s?.actions?.map((a) => a.command);
const CONNECTED = 'spannercg is connected to Cloud Spanner';
const NONE = 'spannercg is ready; no database is connected';
/** The question whose title it is, or undefined. */
const asked = (o: Oide, title: string) => o.questions.filter((q) => q.title === title).at(-1);
/** On a computer that is connected already. */
function connected(names: string[], google: Partial<Google> = {}) {
  const pc = computer(names, google);
  pc.connect({ backend: 'cloud', ...TARGET });
  return pc;
}
const published = (pc: CloudComputer) => pc.google().databases[ADDRESS] ?? [];
const cloudWork = (pc: CloudComputer) => pc.work().filter((j) => j.into.startsWith('cloud:'));

describe('Cloud Spanner: the settings', () => {
  it('opens the settings and names the empty ones, and starts nothing', { timeout: TIMEOUT }, async () => {
    const pc = computer();
    const o = pc.oide(undefined, {});
    await text(o, NONE);
    // Not offered before one of the settings is filled in.
    expect(o.status()?.actions).toEqual(expect.arrayContaining([{ command: USE, title: 'Use local Spanner Omni' }]));
    expect(commands(o.status())).not.toContain(CONNECT);
    expect(await o.press(CONNECT)).toEqual({ openSettings: true, message: expect.stringMatching(/Fill in spannercg\.cloudProject and spannercg\.cloudInstance/) });
    o.settings.set('spannercg.cloudProject', 'acme-prod');
    expect((await o.press(CONNECT))?.message).toMatch(/Fill in spannercg\.cloudInstance below/);
    await quiet();
    expect([pc.gcloudRuns(), pc.runs('spannercg').filter((r) => r.startsWith('connect'))]).toEqual([[], []]);
  });

  it.each(['acme prod', 'acme"prod', "acme'prod", 'acme-prod;calc', 'acme-prod&calc', 'acme|prod', 'acme-prod$(calc)', 'acme`prod', 'acme%PATH%', 'acme^prod', 'acme>prod', '--reconfigure', 'acme-prod\ncalc', 'acme-prod\n', '../acme-prod', 'ACME-prod', 'acme'])(
    'refuses the project id %j before anything runs',
    { timeout: TIMEOUT },
    async (project) => {
      expect(targetFrom({ ...TARGET, project })).toEqual({ problem: expect.stringMatching(/^Correct spannercg\.cloudProject/) });
      expect('problem' in targetFrom({ ...TARGET, instance: `${project} ` })).toBe(true);
      expect('problem' in targetFrom({ ...TARGET, registryDatabase: `${project} ` })).toBe(true);
    },
  );

  it('a refused project id starts no program', { timeout: TIMEOUT }, async () => {
    const pc = computer();
    const o = pc.oide(undefined, { 'spannercg.cloudProject': 'acme prod" & calc', 'spannercg.cloudInstance': 'team-graph' });
    await text(o, NONE);
    const before = pc.runs('spannercg');
    expect(await o.press(CONNECT)).toEqual({ openSettings: true, message: expect.stringMatching(/^Correct spannercg\.cloudProject.*Nothing was started/) });
    await quiet();
    expect(pc.runs('spannercg')).toEqual(before);
    expect([pc.gcloudRuns(), o.questions, pc.connection()]).toEqual([[], [], undefined]);
  });

  it('takes real ids, each as an argument of its own', () => {
    const to = targetFrom({ project: 'example.com:acme-prod', instance: 'team-graph', registryDatabase: '' });
    if (!('target' in to)) throw new Error(to.problem);
    const args = connectArgs(to.target);
    expect(args).toEqual(['connect', '--project', 'example.com:acme-prod', '--instance', 'team-graph', '--registry-db', 'codegraph-registry']);
    expect(programCommand('/usr/bin/spannercg', args, 'linux')).toEqual({ file: '/usr/bin/spannercg', args, verbatim: false });
    // What a .cmd shim is started with: nothing that cmd.exe reads.
    expect(programCommand('C:\\npm\\spannercg.cmd', args, 'win32', { ComSpec: 'cmd.exe' }).args.at(-1)).toBe(`""C:\\npm\\spannercg.cmd" ${args.join(' ')}"`);
  });

  it('takes a connection from spannercg only when its names have the right format', () => {
    expect(cloudOf({ backend: 'cloud', project: 'acme-prod', instance: 'team-graph' })).toEqual(TARGET);
    expect(cloudOf({ backend: 'cloud', project: 'acme-prod', instance: 'team graph' })).toBeUndefined();
    expect(cloudOf({ backend: 'omni', endpoint: 'localhost:15000' })).toBeUndefined();
  });
});

describe('Cloud Spanner: connecting', () => {
  it('connects without a question where there was no database, and publishes nothing', { timeout: TIMEOUT }, async () => {
    const pc = computer(['billing']);
    const o = pc.oide();
    await text(o, NONE);
    await vi.waitFor(() => expect(o.of(pc.projects[0]!)?.text).toMatch(/^Indexed/), soon);
    await o.press(CONNECT);
    await text(o, CONNECTED);
    expect(pc.runs('spannercg')).toContain('connect --project acme-prod --instance team-graph --registry-db codegraph-registry');
    expect(pc.connection()).toMatchObject({ backend: 'cloud', ...TARGET });
    expect([o.questions, pc.gcloudRuns(), pc.runs('docker')]).toEqual([[], [], []]);
    expect(o.status()?.detail).toContain('Cloud Spanner instance team-graph in project acme-prod');
    // The status says what is not there yet.
    await vi.waitFor(() => expect(o.status()?.detail).toMatch(/not in this database: billing\./), soon);
    await quiet();
    expect(cloudWork(pc)).toEqual([]);
  });

  it('asks before the Google sign-in, runs it with gcloud, and then connects', { timeout: TIMEOUT }, async () => {
    const pc = computer([], { signedIn: false, account: false });
    let yes = false;
    const o = pc.oide(() => yes);
    await text(o, NONE);
    await o.press(CONNECT);
    await text(o, /^Sign in to Google Cloud/);
    expect(asked(o, 'Sign in to Google Cloud')?.detail).toMatch(/does not read, store or log the sign-in/);
    expect(o.status()).toMatchObject({ state: 'attention' });
    expect(commands(o.status())?.[0]).toBe(SIGN_IN);
    expect([pc.gcloudRuns(), pc.connection()]).toEqual([[], undefined]);

    yes = true;
    await o.press(SIGN_IN);
    // The sign-in alone is enough, although `connect` does not see an account.
    await text(o, CONNECTED);
    expect(pc.gcloudRuns()).toEqual(['auth application-default login']);
    expect(pc.connection()).toEqual({ backend: 'cloud', ...TARGET });
    expect(o.statuses.some((s) => s.state === 'working' && s.text.startsWith('Waiting for you to sign in') && s.actions?.[0]?.command === CANCEL_SIGN_IN)).toBe(true);
  });

  it('connects on Windows, where spannercg cannot start gcloud although the person is signed in', { timeout: TIMEOUT }, async () => {
    const pc = computer([], { account: false });
    pc.connect({ backend: 'omni', endpoint: 'localhost:15999', later: 'kept' });
    const o = pc.oide();
    await text(o, "spannercg's database cannot be reached");
    await o.press(CONNECT);
    await text(o, CONNECTED);
    expect(pc.gcloudRuns()).toEqual([]);
    expect(pc.connection()).toEqual({ backend: 'cloud', later: 'kept', ...TARGET });
  });

  it('ends a sign-in that the person cancels, and one that fails without its token', { timeout: TIMEOUT }, async () => {
    const pc = computer([], { signedIn: false, login: 'hang' });
    const o = pc.oide();
    await text(o, NONE);
    await o.press(CONNECT);
    await text(o, /^Waiting for you to sign in/);
    await vi.waitFor(() => expect(pc.gcloudRuns()).toHaveLength(1), soon);
    await o.press(CANCEL_SIGN_IN);
    await text(o, /^Sign in to Google Cloud: /);
    pc.changeGoogle({ login: 'fail' });
    await o.press(SIGN_IN);
    await text(o, 'Signing in to Google Cloud did not work');
    expect(o.status()?.detail).toContain('access denied');
    expect(pc.connection()).toBeUndefined();
  });

  it('says that gcloud is missing, with its download page', { timeout: TIMEOUT }, async () => {
    const pc = computer();
    pc.s.remove('gcloud');
    const o = pc.oide();
    await text(o, NONE);
    await o.press(CONNECT);
    await text(o, /needs the Google Cloud CLI \(gcloud\), which was not found/);
    expect(commands(o.status())).toContain(CONNECT);
    expect(commands(o.status())?.[0]).toBe(GET_GCLOUD);
    await o.press(GET_GCLOUD);
    expect(o.opened).toEqual([GCLOUD_URL]);
    expect(o.questions).toEqual([]);
    expect(pc.runs('spannercg').some((r) => r.startsWith('connect'))).toBe(false);
  });

  it.each<[string, Partial<Google>, RegExp, RegExp, string]>([
    ['no permission', { role: 'none' }, /^Your Google account has no permission to read Cloud Spanner instance team-graph$/, /roles\/spanner\.databaseReader/, CONNECT],
    ['an unknown instance', { instances: [] }, /^There is no Cloud Spanner instance team-graph$/, /spannercg\.cloudInstance.*does not create an instance, because it costs money/, GUIDE],
    ['no connection', { online: false }, /^Google Cloud cannot be reached$/, /internet connection/, CONNECT],
  ])('says what is wrong: %s', { timeout: TIMEOUT }, async (_, google, line, detail, action) => {
    const pc = computer([], google);
    const o = pc.oide();
    await text(o, NONE);
    await o.press(CONNECT);
    await text(o, line);
    expect(o.status()).toMatchObject({ state: 'error', detail: expect.stringMatching(detail) });
    expect(commands(o.status())).toContain(action);
    expect(pc.connection()).toBeUndefined();
    if (action === GUIDE) {
      await o.press(GUIDE);
      expect(o.opened).toEqual([GUIDE_URL]);
    }
    // The same after a start with that connection, where the sign-in or the network can be gone.
    pc.connect({ backend: 'cloud', ...TARGET });
    const next = pc.oide();
    await text(next, line);
    expect(commands(next.status())).toContain(CHECK);
    pc.changeGoogle({ role: 'publish', instances: ['acme-prod/team-graph'], online: true });
    await next.press(CHECK);
    await text(next, CONNECTED);
  });

  it('applies corrected settings when the saved connection has a problem', { timeout: TIMEOUT }, async () => {
    const pc = connected([], { instances: ['acme-prod/new-graph'] });
    const o = pc.oide();
    await text(o, 'There is no Cloud Spanner instance team-graph');
    expect(commands(o.status())).toEqual([CHECK, GUIDE, CONNECT]);
    o.settings.set('spannercg.cloudInstance', 'new-graph');
    await o.press(CONNECT);
    await text(o, CONNECTED);
    expect(pc.connection()).toMatchObject({ instance: 'new-graph' });
    // The same with a sign-in in between: it goes on to the new instance, and asks about the change once.
    pc.changeGoogle({ signedIn: false, instances: ['acme-prod/third-graph'] });
    await o.press(CHECK);
    await text(o, /^Sign in to Google Cloud/);
    expect(commands(o.status())).toEqual([SIGN_IN, CHECK, CONNECT]);
    o.settings.set('spannercg.cloudInstance', 'third-graph');
    await o.press(CONNECT);
    await text(o, CONNECTED);
    expect(pc.connection()).toMatchObject({ instance: 'third-graph' });
    expect(o.questions.filter((q) => q.title === 'Connect to Cloud Spanner')).toHaveLength(2);
  });

  it('does not take a network that cannot reach the sign-in server for an expired sign-in', () => {
    const wrapped = (why: string) => `2 UNKNOWN: Getting metadata from plugin failed with error: ${why}`;
    const offline = wrapped('request to [hidden] failed, reason: getaddrinfo ENOTFOUND oauth2.googleapis.com');
    expect([explain(offline, TARGET)?.kind, needsSignIn(offline), isOffline(offline)]).toEqual(['connection', false, true]);
    for (const why of [wrapped('invalid_grant'), wrapped('invalid_rapt, request timed out'), wrapped('')]) expect([explain(why, TARGET)?.kind, needsSignIn(why), isOffline(why)]).toEqual(['sign-in', true, false]);
  });

  it('tells a missing registry database and an API that is off from a missing instance', () => {
    expect(explain('5 NOT_FOUND: Database not found: projects/p/instances/i/databases/codegraph-registry', TARGET)?.kind).toBe('registry');
    expect(explain('7 PERMISSION_DENIED: Cloud Spanner API has not been used in project 1 before or it is disabled.', TARGET)?.kind).toBe('api');
    expect(explain('Your Google Cloud sign-in has expired and needs re-authentication', TARGET)?.kind).toBe('sign-in');
    expect(explain('7 PERMISSION_DENIED', TARGET, 'publish')?.detail).toMatch(/roles\/spanner\.databaseUser.*roles\/spanner\.databaseAdmin/);
    expect(explain('boom', TARGET)).toBeUndefined();
  });
});

describe('Cloud Spanner: secrets', () => {
  it('no token or account name of an error reaches a status, a message or the log', { timeout: TIMEOUT }, async () => {
    // Every error of the stand-ins quotes both.
    const pc = computer(['billing'], { role: 'none', login: 'fail' });
    const o = pc.oide();
    const seen: unknown[] = [];
    await text(o, NONE);
    await o.press(CONNECT);
    await text(o, /no permission/);
    pc.changeGoogle({ signedIn: false });
    await o.press(CONNECT);
    await text(o, 'Signing in to Google Cloud did not work');
    pc.changeGoogle({ signedIn: true, role: 'read' });
    await o.press(CONNECT);
    await text(o, CONNECTED);
    const [p] = pc.projects;
    await vi.waitFor(() => expect(commands(o.of(p!))).toContain(PUBLISH), soon);
    seen.push(await o.press(PUBLISH, p));
    await vi.waitFor(() => expect(o.of(p!)?.state).toBe('error'), soon);
    seen.push(o.of(p!), o.statuses, o.questions);
    // It was there to leak, and the rest of the text is shown.
    expect(o.of(p!)?.detail).toContain('Caller is missing IAM permission');
    expect(pc.log.join('\n')).toContain('PERMISSION_DENIED');
    for (const where of [JSON.stringify(seen), pc.log.join('\n'), ...readdirSync(pc.s.storagePath).map((f) => readFileSync(path.join(pc.s.storagePath, f), 'utf8'))]) {
      for (const secret of [TOKEN, ACCOUNT, 'a0AfH6', '1//0g', 's3cretState', 'code_challenge']) expect(where).not.toContain(secret);
    }
  });

  it.each([
    [`Bearer ${TOKEN}`, 'Bearer [hidden]'],
    ['\u001b[31mya29\u001b[0m.abcdefghijk done', '[hidden] done'],
    ['{"refresh_token": "1//0gAbCdEfGhIjK", "client_secret":"GOCSPX-abc"}', '{"refresh_token": "[hidden]", "client_secret":"[hidden]"}'],
    ['id eyJhbGciOi.eyJzdWIi.sig-x end', 'id [hidden] end'],
    ['-----BEGIN PRIVATE KEY-----\nMIIE\nabc\n-----END PRIVATE KEY-----\nrest', '[hidden]\nrest'],
    ['open https://accounts.google.com/o/oauth2/auth?state=1&x=2 now', 'open [hidden] now'],
    ['cannot fetch https://ada:hunter2@git.acme.example/shop.git', 'cannot fetch https://[hidden]@git.acme.example/shop.git'],
    [`${ACCOUNT} has no access`, '[account] has no access'],
    // What a person needs to read stays.
    ['7 PERMISSION_DENIED: spanner.sessions.create on projects/acme-prod/instances/team-graph (@google-cloud/spannercg@0.1.19)', '7 PERMISSION_DENIED: spanner.sessions.create on projects/acme-prod/instances/team-graph (@google-cloud/spannercg@0.1.19)'],
  ])('hides what signs someone in: %j', (said, shown) => {
    expect(redact(said)).toBe(shown);
  });

  it('hides a token before the text is cut to fit', () => {
    expect(errorText(`${'x'.repeat(490)} ${TOKEN}`, '', '')).not.toContain('ya29');
  });

  it('no code of the extension names a file or variable that holds Google credentials', () => {
    const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
    const files = readdirSync(dist).filter((f) => f.endsWith('.js'));
    expect(files).toContain('cloud.js');
    for (const f of files) {
      expect(readFileSync(path.join(dist, f), 'utf8'), f).not.toMatch(/application_default_credentials|credentials\.db|access_tokens\.db|legacy_credentials|GOOGLE_APPLICATION_CREDENTIALS|CLOUDSDK_|print-access-token|print-identity-token|['"`/\\]gcloud['"`/\\](?!, env)/i);
    }
  });
});

describe('Cloud Spanner: read or publish', () => {
  // `shop` has an index, so oIDE syncs it once by itself after the start. A press during that sync adds nothing; one after it syncs again.
  it.each([
    ['during', ['billing', 'shop']],
    ['after', ['billing', 'shop', 'shop']],
  ] as const)('runs no index or sync against it for a project without the yes (Sync now %s the first sync)', { timeout: TIMEOUT }, async (press, synced) => {
    const pc = connected(['billing', 'shop']);
    const [billing, shop] = pc.projects as [ProjectInfo, ProjectInfo];
    mkdirSync(path.join(shop.path, '.spannercg'));
    const syncs = () => pc.work().filter((j) => j.args === 'sync').map((j) => j.project).sort();
    pc.jobsDo('hold', true);
    const o = pc.oide((q) => q.title !== 'Publish to Cloud Spanner');
    await vi.waitFor(() => expect(syncs()).toEqual(['shop']), soon);
    if (press === 'during') await o.press(SYNC, shop);
    pc.jobsDo('hold', false);
    await vi.waitFor(() => expect([commands(o.of(billing)), commands(o.of(shop))]).toEqual([[INDEX, PUBLISH], [PUBLISH]]), soon);
    expect(o.of(billing)?.actions?.map((a) => a.title)).toEqual(['Index on this computer', 'Publish to Cloud Spanner']);
    // Asked, and said no; and whatever else the person can start.
    expect((await o.press(PUBLISH, billing))?.message).toBe('Nothing was published.');
    await o.press('spannercg.setupProject', billing);
    await vi.waitFor(() => expect(o.projectState.get(billing.id)).toBe('ready'), soon);
    // One job runs at a time, so the first sync of `shop` ended before `billing` was indexed.
    await o.press(SYNC, billing);
    if (press === 'after') await o.press(SYNC, shop);
    await vi.waitFor(() => expect(syncs()).toEqual(synced), soon);
    await vi.waitFor(() => expect(o.projectState.get(shop.id)).toBe('ready'), soon);
    await o.press('spannercg.rebuildProject', shop);
    await vi.waitFor(() => expect(pc.work().some((j) => j.project === 'shop' && j.args === 'index')).toBe(true), soon);
    await quiet();
    expect(syncs()).toEqual(synced);
    // All of it stayed on this computer: an empty id, and no database.
    expect(pc.work().length).toBeGreaterThanOrEqual(4);
    expect(pc.work().every((j) => j.repoId === '' && j.into === '')).toBe(true);
    expect(published(pc)).toEqual([]);
  });

  it('never indexes or syncs a project that only reads; its state is shared', { timeout: TIMEOUT }, async () => {
    const pc = connected(['bound', 'cloned'], { databases: { [ADDRESS]: ['acme/bound', 'acme/cloned'] } });
    const [bound, cloned] = pc.projects as [ProjectInfo, ProjectInfo];
    writeFileSync(path.join(bound.path, 'spannercg.json'), '{"repoId":"acme/bound"}');
    // Only the git remote says which repo it is.
    pc.origin('git@github.com:acme/cloned.git');
    const o = pc.oide(() => true);
    // The menu's state is set a moment before the status is shown, and until the database was read the status is another one.
    const shared = ['shared', 'Shared: agents read it from Cloud Spanner'];
    await vi.waitFor(() => expect([bound, cloned].map((p) => [o.projectState.get(p.id), o.of(p)?.text])).toEqual([shared, shared]), soon);
    expect(o.of(bound)).toMatchObject({ state: 'ok', text: 'Shared: agents read it from Cloud Spanner', detail: expect.not.stringContaining('list_repos') });
    expect(o.of(cloned)).toMatchObject({ state: 'ok', text: 'Shared: agents read it from Cloud Spanner', detail: expect.stringContaining('"acme/cloned"') });
    for (const p of [bound, cloned]) {
      expect(commands(o.of(p))).not.toContain(PUBLISH);
      // Not even with a button from before.
      expect((await o.press(PUBLISH, p))?.message).toMatch(/^Nothing was published\. Your team published it already/);
      expect((await o.press('spannercg.setupProject', p))?.message).toMatch(/already indexed; nothing was changed/);
      o.filesChanged({ projectId: p.id, paths: ['src/a.ts'] });
      await o.press(SYNC, p);
    }
    await quiet();
    expect(pc.work()).toEqual([]);
    expect(o.questions).toEqual([]);
    expect(o.status()?.detail).not.toContain('not in this database');
  });

  it('publishes after a yes that names the instance and what is uploaded, and then keeps it up to date', { timeout: TIMEOUT }, async () => {
    const pc = connected(['billing', 'other']);
    const [p, other] = pc.projects as [ProjectInfo, ProjectInfo];
    // A repo's own setting would store the source. The yes does not cover that.
    writeFileSync(path.join(p.path, 'spannercg.json'), '{"storeSource":true}');
    const o = pc.oide();
    await vi.waitFor(() => expect(commands(o.of(p))).toContain(PUBLISH), soon);
    expect((await o.press(PUBLISH, p))?.message).toMatch(/^Publishing billing to team-graph/);
    const q = asked(o, 'Publish to Cloud Spanner')!;
    expect(q.message).toBe('Publish billing to the Cloud Spanner instance team-graph?');
    for (const part of ['project acme-prod', 'paths of the files', 'signatures and their doc comments', 'not committed', 'Not uploaded: the text of the files']) expect(q.detail).toContain(part);
    const id = repoIdFor(p);
    await vi.waitFor(() => expect(published(pc)).toEqual([id]), soon);
    await vi.waitFor(() => expect(o.of(p)).toMatchObject({ state: 'ok', detail: expect.stringContaining(`In the database as "${id}"`) }), soon);
    expect(o.projectState.get(p.id)).toBe('ready');
    expect(commands(o.of(p)) ?? []).not.toContain(PUBLISH);
    await o.press(SYNC, p);
    await vi.waitFor(() => expect(cloudWork(pc).map((j) => j.args)).toEqual(['index', 'sync']), soon);
    expect(cloudWork(pc)).toEqual(['index', 'sync'].map((args) => ({ args, project: 'billing', repoId: id, into: ADDRESS, storeSource: '0' })));
    expect(pc.work().some((j) => j.args.includes('store-source'))).toBe(false);

    // The yes holds after a restart, for this project and this instance only.
    const next = pc.oide(() => false);
    await vi.waitFor(() => expect(next.of(p)?.detail).toContain('oIDE publishes this project there'), soon);
    await next.press(SYNC, p);
    await vi.waitFor(() => expect(cloudWork(pc)).toHaveLength(3), soon);
    expect(commands(next.of(other))).toContain(PUBLISH);
    pc.changeGoogle({ instances: ['acme-prod/team-graph', 'acme-prod/second'] });
    pc.connect({ backend: 'cloud', ...TARGET, instance: 'second' });
    await next.press(CHECK);
    await vi.waitFor(() => expect(commands(next.of(p))).toContain(PUBLISH), soon);
    await next.press(SYNC, p);
    await quiet();
    expect(Object.keys(pc.google().databases)).toEqual([ADDRESS]);
    expect(cloudWork(pc)).toHaveLength(3);
  });

  it('says which role is missing when publishing is refused, and Retry publishes', { timeout: TIMEOUT }, async () => {
    const pc = connected(['billing'], { role: 'read' });
    const [p] = pc.projects as [ProjectInfo];
    const o = pc.oide();
    await vi.waitFor(() => expect(commands(o.of(p))).toContain(PUBLISH), soon);
    await o.press(PUBLISH, p);
    await vi.waitFor(() => expect(o.of(p)).toMatchObject({ state: 'error', text: expect.stringContaining('no permission to publish'), detail: expect.stringContaining('roles/spanner.databaseUser') }), soon);
    pc.changeGoogle({ role: 'publish' });
    await o.press(INDEX, p);
    await vi.waitFor(() => expect(published(pc)).toEqual([repoIdFor(p)]), soon);
    await vi.waitFor(() => expect(o.of(p)?.state).toBe('ok'), soon);
  });

  it('without a connection the local index is synced all the same, and Cloud Spanner gets it later', { timeout: TIMEOUT }, async () => {
    const pc = connected(['billing']);
    const [p] = pc.projects as [ProjectInfo];
    const o = pc.oide();
    await vi.waitFor(() => expect(commands(o.of(p))).toContain(PUBLISH), soon);
    await o.press(PUBLISH, p);
    await vi.waitFor(() => expect(o.of(p)?.detail).toContain('In the database as'), soon);
    pc.changeGoogle({ online: false });
    await o.press(SYNC, p);
    await vi.waitFor(() => expect(o.of(p)?.text).toBe('Up to date on this computer; Cloud Spanner cannot be reached'), soon);
    expect(pc.work().at(-1)).toMatchObject({ args: 'sync', repoId: '', into: '' });
    pc.changeGoogle({ online: true });
    await o.press(SYNC, p);
    await vi.waitFor(() => expect(pc.work().at(-1)).toMatchObject({ args: 'sync', into: ADDRESS }), soon);
    await vi.waitFor(() => expect(o.of(p)?.state).toBe('ok'), soon);
  });

  it('a sync with an expired sign-in keeps the local index and offers to sign in', { timeout: TIMEOUT }, async () => {
    const pc = connected(['billing']);
    const [p] = pc.projects as [ProjectInfo];
    const o = pc.oide();
    await vi.waitFor(() => expect(commands(o.of(p))).toContain(PUBLISH), soon);
    await o.press(PUBLISH, p);
    await vi.waitFor(() => expect(o.of(p)?.detail).toContain('In the database as'), soon);
    pc.changeGoogle({ signedIn: false });
    await o.press(SYNC, p);
    await vi.waitFor(() => expect(o.of(p)).toMatchObject({ state: 'error', detail: expect.stringMatching(/Sign in to Google Cloud[\s\S]*still has the older graph/) }), soon);
    expect(commands(o.of(p))).toEqual([SIGN_IN, SYNC]);
    // The index on this computer got the change all the same.
    expect(pc.work().at(-1)).toMatchObject({ args: 'sync', into: '' });
    await o.press(SIGN_IN, p);
    await vi.waitFor(() => expect(cloudWork(pc).filter((j) => j.args === 'sync')).toHaveLength(1), soon);
    await vi.waitFor(() => expect(o.of(p)?.state).toBe('ok'), soon);
  });

  it('goes on with a publish that the end of oIDE cut short, and deletes nothing in the cloud', { timeout: TIMEOUT }, async () => {
    const pc = connected(['billing']);
    const [p] = pc.projects as [ProjectInfo];
    const id = repoIdFor(p);
    mkdirSync(path.join(p.path, '.spannercg'));
    mkdirSync(pc.s.storagePath, { recursive: true });
    writeFileSync(path.join(pc.s.storagePath, 'published.json'), JSON.stringify({ [p.id]: { [ADDRESS]: { repoId: id, at: '2026-12-23T10:00:00Z', begun: true } } }));
    const o = pc.oide();
    await vi.waitFor(() => expect(published(pc)).toEqual([id]), soon);
    expect(o.questions).toEqual([]);
    // It had arrived, but oIDE did not see that.
    pc.stop();
    writeFileSync(path.join(pc.s.storagePath, 'published.json'), JSON.stringify({ [p.id]: { [ADDRESS]: { repoId: id, at: '2026-12-23T10:00:00Z', begun: true } } }));
    const next = pc.oide();
    await vi.waitFor(() => expect(next.of(p)?.detail).toContain('In the database as'), soon);
    await next.press(INDEX, p);
    await quiet();
    expect(pc.work().some((j) => j.args.startsWith('drop-repo'))).toBe(false);
    expect(published(pc)).toEqual([id]);
  });

  it('a publish that the person cancels does not start again by itself', { timeout: TIMEOUT }, async () => {
    const pc = connected(['billing']);
    const [p] = pc.projects as [ProjectInfo];
    mkdirSync(path.join(p.path, '.spannercg'));
    const o = pc.oide(undefined, { 'spannercg.autoSync': false });
    await vi.waitFor(() => expect(commands(o.of(p))).toEqual([PUBLISH]), soon);
    pc.jobsDo('hold', true);
    await o.press(PUBLISH, p);
    await vi.waitFor(() => expect(cloudWork(pc)).toHaveLength(1), soon);
    await o.press('spannercg.cancelIndex', p);
    pc.jobsDo('hold', false);
    await vi.waitFor(() => expect(commands(o.of(p))).toEqual([PUBLISH]), soon);
    await quiet();
    expect([cloudWork(pc).length, published(pc), existsSync(path.join(p.path, '.spannercg'))]).toEqual([1, [], true]);
    // Nor after a restart, before a new yes.
    const next = pc.oide(undefined, { 'spannercg.autoSync': false });
    await vi.waitFor(() => expect(commands(next.of(p))).toEqual([PUBLISH]), soon);
    await quiet();
    expect(cloudWork(pc)).toHaveLength(1);
    await next.press(PUBLISH, p);
    await vi.waitFor(() => expect(published(pc)).toHaveLength(1), soon);
  });

  /** One computer of a team that has the same repo, so its oIDE and a teammate's give it the same id. */
  function teammates(google: Partial<Google> = {}) {
    const pc = connected(['billing'], google);
    pc.origin('git@github.com:acme/billing.git');
    const id = sharedIds('git@github.com:acme/billing.git', '')!.ours;
    return { pc, p: pc.projects[0]!, id, teammatePublishes: () => pc.changeGoogle({ role: 'publish', databases: { [ADDRESS]: [id] } }) };
  }
  /** It reads the teammate's graph, and nothing of what follows touches that. */
  async function onlyReads(pc: CloudComputer, o: Oide, p: ProjectInfo) {
    await vi.waitFor(() => expect([o.projectState.get(p.id), o.of(p)?.text]).toEqual(['shared', 'Shared: agents read it from Cloud Spanner']), soon);
    expect(existsSync(path.join(p.path, '.spannercg'))).toBe(false);
    const before = cloudWork(pc);
    o.filesChanged({ projectId: p.id, paths: ['a.ts'] });
    await o.press(SYNC, p);
    expect((await o.press(PUBLISH, p))?.message).toMatch(/Your team published it already/);
    const next = pc.oide();
    await vi.waitFor(() => expect(next.projectState.get(p.id)).toBe('shared'), soon);
    await quiet();
    expect(cloudWork(pc)).toEqual(before);
  }

  it.each(['Retry', 'a restart'])('a publish that was refused does not make a graph that a teammate publishes later its own: %s', { timeout: TIMEOUT }, async (how) => {
    const { pc, p, id, teammatePublishes } = teammates({ role: 'read' });
    const o = pc.oide();
    await vi.waitFor(() => expect(commands(o.of(p))).toContain(PUBLISH), soon);
    await o.press(PUBLISH, p);
    await vi.waitFor(() => expect(o.of(p)?.text).toMatch(/no permission to publish/), soon);
    expect(cloudWork(pc)).toMatchObject([{ args: 'index', repoId: id }]);
    teammatePublishes();
    const now = how === 'Retry' ? o : pc.oide();
    if (how === 'Retry') await o.press(INDEX, p);
    await onlyReads(pc, now, p);
    expect(cloudWork(pc)).toHaveLength(1);
  });

  it('nor does one that was cancelled', { timeout: TIMEOUT }, async () => {
    const { pc, p, teammatePublishes } = teammates();
    const o = pc.oide();
    await vi.waitFor(() => expect(commands(o.of(p))).toContain(PUBLISH), soon);
    pc.jobsDo('hold', true);
    await o.press(PUBLISH, p);
    await vi.waitFor(() => expect(cloudWork(pc)).toHaveLength(1), soon);
    await o.press('spannercg.cancelIndex', p);
    await vi.waitFor(() => expect(o.projectState.get(p.id)).toBe('failed'), soon);
    pc.jobsDo('hold', false);
    teammatePublishes();
    await o.press(CHECK);
    await onlyReads(pc, o, p);
  });

  it('nor one during which the teammate was faster', { timeout: TIMEOUT }, async () => {
    const { pc, p, teammatePublishes } = teammates();
    const o = pc.oide();
    await vi.waitFor(() => expect(commands(o.of(p))).toContain(PUBLISH), soon);
    pc.jobsDo('hold', true);
    await o.press(PUBLISH, p);
    await vi.waitFor(() => expect(cloudWork(pc)).toHaveLength(1), soon);
    teammatePublishes();
    pc.jobsDo('hold', false);
    await onlyReads(pc, o, p);
  });

  it('nor one that was published from here, deleted, and then published by a teammate', { timeout: TIMEOUT }, async () => {
    const { pc, p, id, teammatePublishes } = teammates();
    const o = pc.oide();
    await vi.waitFor(() => expect(commands(o.of(p))).toContain(PUBLISH), soon);
    await o.press(PUBLISH, p);
    await vi.waitFor(() => expect(o.of(p)?.detail).toContain('In the database as'), soon);
    pc.changeGoogle({ databases: {} });
    await o.press(CHECK);
    await vi.waitFor(() => expect(o.of(p)?.detail).toContain('Someone deleted it there'), soon);
    const before = cloudWork(pc).length;
    teammatePublishes();
    await o.press(CHECK);
    await vi.waitFor(() => expect(o.of(p)?.detail).toContain('oIDE publishes nothing to it'), soon);
    // Its own finished index stays, and is synced on this computer alone.
    await o.press(SYNC, p);
    await vi.waitFor(() => expect(pc.work().at(-1)).toMatchObject({ args: 'sync', into: '' }), soon);
    await quiet();
    expect([cloudWork(pc).length, published(pc)]).toEqual([before, [id]]);
  });

  it('Remove ends publishing, leaves the graph to the team, and Publish asks again', { timeout: TIMEOUT }, async () => {
    const pc = connected(['billing']);
    const [p] = pc.projects as [ProjectInfo];
    const o = pc.oide();
    await vi.waitFor(() => expect(commands(o.of(p))).toContain(PUBLISH), soon);
    await o.press(PUBLISH, p);
    await vi.waitFor(() => expect(o.of(p)?.detail).toContain('In the database as'), soon);
    await o.press('spannercg.removeProject', p);
    expect(asked(o, 'Remove spannercg index')?.detail).toMatch(/published to Cloud Spanner stays there/);
    await vi.waitFor(() => expect(existsSync(path.join(p.path, '.spannercg'))).toBe(false), soon);
    await vi.waitFor(() => expect(o.projectState.get(p.id)).toBe('shared'), soon);
    const before = cloudWork(pc).length;
    o.filesChanged({ projectId: p.id, paths: ['a.ts'] });
    await quiet();
    expect([published(pc), cloudWork(pc).length]).toEqual([[repoIdFor(p)], before]);
    const questions = o.questions.length;
    await o.press(PUBLISH, p);
    expect(o.questions).toHaveLength(questions + 1);
    // The graph is there, so a sync brings it up to date.
    await vi.waitFor(() => expect(cloudWork(pc).at(-1)?.args).toBe('sync'), soon);
    expect(pc.work().some((j) => j.args.startsWith('drop-repo'))).toBe(false);
  });

  it('fits the dialog, and gives a repo the same id on every computer', () => {
    const q = publishQuestion({ id: 'p', name: 'x'.repeat(300), path: '/x', trusted: true }, { ...TARGET, instance: `a${'b'.repeat(63)}` }, 'x'.repeat(128));
    expect([q.title.length <= 80, q.message.length <= 300, q.detail!.length <= 2000, q.detail!.split('\n').length <= 20, q.confirmLabel.length <= 30]).toEqual([true, true, true, true, true]);
    const ssh = sharedIds('git@github.com:acme/Billing.git', '');
    expect(ssh).toEqual({ ours: expect.stringMatching(/^billing-[0-9a-f]{10}$/), upstream: 'acme/Billing' });
    for (const url of ['https://github.com/acme/billing', 'https://ada:t0ken@github.com/acme/billing.git/', 'ssh://git@github.com:22/acme/billing.git']) expect(sharedIds(url, '')?.ours).toBe(ssh?.ours);
    // A folder of a monorepo is not the whole repo.
    expect(sharedIds('git@github.com:acme/billing.git', 'packages/api/')).toEqual({ ours: expect.stringMatching(/^api-/) });
    for (const none of [undefined, '', '/srv/git/billing.git', 'C:\\git\\billing', 'file:///srv/git/billing.git']) expect(sharedIds(none, '')).toBeUndefined();
    expect(cloudEnv(TARGET)).toMatchObject({ SPANNERCG_SPANNER_BACKEND: 'cloud', SPANNERCG_SPANNER_PROJECT: 'acme-prod', SPANNERCG_SPANNER_INSTANCE: 'team-graph', SPANNERCG_STORE_SOURCE: '0' });
  });
});

describe('Cloud Spanner: changing between local and Cloud', () => {
  it('to Cloud and back keeps the local index usable, asks each time, and stops the container meanwhile', { timeout: 120_000 }, async () => {
    const pc = computer(['billing']);
    const [p] = pc.projects as [ProjectInfo];
    let yes = true;
    const o = pc.oide(() => yes);
    await text(o, NONE);
    await o.press(USE);
    await text(o, 'Local Spanner Omni is running');
    const local = pc.connection()!['endpoint']!;
    const id = repoIdFor(p);
    await vi.waitFor(() => expect(o.of(p)?.detail).toContain(`In the database as "${id}"`), soon);

    // A no changes nothing.
    yes = false;
    await o.press(CONNECT);
    await vi.waitFor(() => expect(asked(o, 'Connect to Cloud Spanner')?.detail).toMatch(/old database and the indexes in it are kept/), soon);
    await text(o, 'Local Spanner Omni is running');
    expect([pc.connection()!['endpoint'], pc.world().container?.running]).toEqual([local, true]);

    yes = true;
    await o.press(CONNECT);
    await text(o, CONNECTED);
    expect(pc.world().container?.running).toBe(false);
    expect(pc.world().volume).toBeDefined();
    await vi.waitFor(() => expect(o.status()?.detail).toMatch(/not in this database: billing\./), soon);
    // The index on this computer still answers, and is still brought up to date.
    expect(o.projectState.get(p.id)).toBe('ready');
    expect(existsSync(path.join(p.path, '.spannercg'))).toBe(true);
    await o.press(SYNC, p);
    await vi.waitFor(() => expect(pc.work().at(-1)).toMatchObject({ args: 'sync', into: '' }), soon);
    // Also after a restart, which does not start the container.
    const next = pc.oide(() => yes);
    await text(next, CONNECTED);
    await quiet();
    expect(pc.world().container?.running).toBe(false);

    await next.press(USE);
    await text(next, 'Local Spanner Omni is running');
    expect(asked(next, 'Use local Spanner Omni')?.message).toMatch(/^Change spannercg from Cloud Spanner/);
    expect(pc.connection()).toMatchObject({ backend: 'omni', endpoint: local });
    await vi.waitFor(() => expect(next.of(p)).toMatchObject({ state: 'ok', detail: expect.stringContaining(`In the database as "${id}"`) }), soon);
    // What changed meanwhile goes into the old graph; nothing was dropped or made anew, and nothing went to Cloud Spanner.
    await vi.waitFor(() => expect(pc.work().at(-1)).toMatchObject({ args: 'sync', into: local }), soon);
    expect(pc.work().filter((j) => j.args.startsWith('index'))).toHaveLength(2);
    expect(pc.work().some((j) => j.args.startsWith('drop-repo'))).toBe(false);
    expect([cloudWork(pc), pc.google().databases[local]]).toEqual([[], [id]]);
    await vi.waitFor(() => expect(next.status()?.detail).not.toContain('not in this database'), soon);
  });

  it("goes back to the person's own Spanner Omni, without Docker", { timeout: TIMEOUT }, async () => {
    const pc = computer();
    const net = await import('node:net');
    const server = net.createServer((s) => s.end());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const endpoint = `127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      pc.change((w) => w.reachable.push(endpoint));
      pc.connect({ backend: 'omni', endpoint });
      const o = pc.oide();
      await text(o, 'spannercg is connected to a database');
      await o.press(CONNECT);
      await text(o, CONNECTED);
      await o.press(USE);
      await text(o, 'spannercg is connected to a database');
      expect(asked(o, 'Use local Spanner Omni')?.detail).toContain(`your Spanner Omni at ${endpoint}`);
      expect(pc.connection()).toMatchObject({ backend: 'omni', endpoint });
      expect(pc.runs('docker')).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('a change that fails keeps the connection of before, in both directions', { timeout: TIMEOUT }, async () => {
    const pc = connected([]);
    pc.change((w) => (w.up = false));
    const o = pc.oide();
    await text(o, CONNECTED);
    await o.press(USE);
    await text(o, 'Docker is not running');
    expect(o.status()?.detail).toContain('still uses Cloud Spanner instance team-graph');
    expect(pc.connection()).toMatchObject({ backend: 'cloud' });
    await o.press(CHECK);
    await text(o, CONNECTED);

    pc.change((w) => (w.up = true));
    await o.press(USE);
    await text(o, 'Local Spanner Omni is running');
    pc.changeGoogle({ role: 'none' });
    await o.press(CONNECT);
    await text(o, /no permission/);
    expect(o.status()?.detail).toContain('still uses the database on this computer');
    expect([pc.connection()?.['backend'], pc.world().container?.running]).toEqual(['omni', true]);
    expect(commands(o.status())).toContain(CHECK);
    expect(commands(o.status())).not.toContain(REMOVE);
  });
});
