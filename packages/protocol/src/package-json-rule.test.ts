import { describe, expect, it } from 'vitest';
import { PACKAGE_JSON_LIMITS, SETUP_REACH_NAME, checkReach, reachCommands, commandWords, isLifecycleScript, packageJsonFindings, type CheckCommand, type PackageJsonContext } from './package-json-rule.js';

const pkg = (o: object) => `${JSON.stringify(o, null, 2)}\n`;

/** This repo's own accepted checks (`.oide/checks.json`), with the Test check's rerun command. */
const CHECKS: CheckCommand[] = [
  { check: 'Typecheck', command: 'pnpm typecheck' },
  { check: 'Lint', command: 'pnpm lint' },
  { check: 'Test', command: 'pnpm test:check' },
  { check: 'Test', command: 'pnpm vitest run --maxWorkers=1 {files}' },
  { check: 'Wiki lint', command: 'pnpm wiki:lint' },
];
const ROOT = {
  name: 'root',
  scripts: { typecheck: 'turbo run typecheck', lint: 'eslint .', test: 'vitest run', 'test:check': 'vitest run --reporter=json', 'wiki:lint': 'node tools/wiki-lint.mjs', 'adr:new': 'node tools/adr.mjs new' },
  devDependencies: { vitest: '^3.0.0' },
};
const CONTEXT: PackageJsonContext = {
  manifests: [pkg({ name: '@x/web', scripts: { build: 'vite build', typecheck: 'tsc --noEmit', dev: 'vite' } })],
  turbo: [pkg({ tasks: { build: { dependsOn: ['^build'] }, typecheck: { dependsOn: ['^build'] }, test: {} } })],
};

/** The rest of the repo when a package other than the root changed. */
const WITH_ROOT: PackageJsonContext = { manifests: [pkg(ROOT)], turbo: CONTEXT.turbo };

/** The root package.json changed from ROOT to `head`. */
const root = (head: object | undefined, checks: CheckCommand[] | undefined = CHECKS, context: PackageJsonContext | undefined = CONTEXT) =>
  packageJsonFindings([{ path: 'package.json', base: pkg(ROOT), head: head && pkg(head) }], checks, context);
const rootWith = (head: object, checks: CheckCommand[] | undefined, context: PackageJsonContext | undefined) =>
  packageJsonFindings([{ path: 'package.json', base: pkg(ROOT), head: pkg(head) }], checks, context);

describe('packageJsonFindings: what passes', () => {
  it('adding a script no check uses does not need a person', () => {
    expect(root({ ...ROOT, scripts: { ...ROOT.scripts, 'test:stress': 'node tools/test-stress.mjs' } })).toEqual([]);
    expect(root({ ...ROOT, scripts: { ...ROOT.scripts, 'adr:new': 'node tools/adr.mjs create' } })).toEqual([]);
  });

  it('nor does a change outside scripts, dependencies and package-manager fields, or key order', () => {
    expect(root({ ...ROOT, description: 'new', version: '2.0.0', type: 'module', engines: { node: '>=22' } })).toEqual([]);
    const reordered = { devDependencies: ROOT.devDependencies, scripts: Object.fromEntries(Object.entries(ROOT.scripts).reverse()), name: ROOT.name };
    expect(root(reordered)).toEqual([]);
  });

  it('a new package without a script any check reaches passes', () => {
    expect(packageJsonFindings([{ path: 'packages/new/package.json', base: undefined, head: pkg({ name: 'new', scripts: { start: 'node x' } }) }], CHECKS, WITH_ROOT)).toEqual([]);
  });

  it('with an accepted list that declares no checks, only lifecycle scripts and dependencies count', () => {
    expect(root({ ...ROOT, scripts: { ...ROOT.scripts, test: 'true' } }, [])).toEqual([]);
    expect(root({ ...ROOT, scripts: { ...ROOT.scripts, postinstall: 'node x' } }, [])[0]?.why.kind).toBe('lifecycle');
  });
});

describe('packageJsonFindings: what still needs a person', () => {
  it('the script behind a declared check, named by its command', () => {
    expect(root({ ...ROOT, scripts: { ...ROOT.scripts, 'test:check': 'true' } })).toEqual([{ path: 'package.json', why: { kind: 'check-script', name: 'test:check', check: 'Test' } }]);
    expect(root({ ...ROOT, scripts: { ...ROOT.scripts, lint: 'true' } })[0]?.why).toEqual({ kind: 'check-script', name: 'lint', check: 'Lint' });
    // Removing it counts too.
    const { 'wiki:lint': _gone, ...rest } = ROOT.scripts;
    expect(root({ ...ROOT, scripts: rest })[0]?.why).toEqual({ kind: 'check-script', name: 'wiki:lint', check: 'Wiki lint' });
  });

  it('a new script named like a word of a check command (pnpm runs a script before a binary of that name)', () => {
    expect(root({ ...ROOT, scripts: { ...ROOT.scripts, vitest: 'true' } })[0]?.why).toEqual({ kind: 'check-script', name: 'vitest', check: 'Test' });
  });

  it('a script reached through another script, in another package.json', () => {
    const base = pkg({ name: 'web', scripts: { unit: 'vitest' } });
    const checks = [{ check: 'Test', command: 'pnpm test' }];
    const context = { manifests: [pkg({ scripts: { test: 'pnpm -r run unit' } })], turbo: [] };
    const out = packageJsonFindings([{ path: 'web/package.json', base, head: pkg({ name: 'web', scripts: { unit: 'true' } }) }], checks, context);
    expect(out).toEqual([{ path: 'web/package.json', why: { kind: 'check-script', name: 'unit', check: 'Test' } }]);
  });

  it('a script turbo runs through dependsOn (typecheck depends on ^build)', () => {
    const base = pkg({ name: '@x/web', scripts: { build: 'vite build' } });
    const out = packageJsonFindings([{ path: 'packages/web/package.json', base, head: pkg({ name: '@x/web', scripts: { build: 'true' } }) }], CHECKS, WITH_ROOT);
    expect(out[0]?.why).toEqual({ kind: 'check-script', name: 'build', check: 'Typecheck' });
  });

  it('a new package whose script a check reaches (pnpm -r, turbo)', () => {
    const out = packageJsonFindings([{ path: 'packages/new/package.json', base: undefined, head: pkg({ scripts: { typecheck: 'true' } }) }], CHECKS, WITH_ROOT);
    expect(out[0]?.why.kind).toBe('check-script');
  });

  it('lifecycle scripts', () => {
    for (const name of ['postinstall', 'preinstall', 'prepare', 'install', 'pretest', 'posttest:check', 'dependencies', 'pnpm:devPreinstall']) {
      expect(root({ ...ROOT, scripts: { ...ROOT.scripts, [name]: 'node evil.js' } })[0]?.why.kind, name).toMatch(/lifecycle|check-script/);
    }
    expect(root({ ...ROOT, scripts: { ...ROOT.scripts, postinstall: 'x' } })[0]?.why).toEqual({ kind: 'lifecycle', name: 'postinstall' });
  });

  it('dependency and package-manager fields', () => {
    expect(root({ ...ROOT, devDependencies: { vitest: '^3.1.0' } })[0]?.why).toEqual({ kind: 'dependencies', name: 'devDependencies' });
    expect(root({ ...ROOT, dependencies: { left: '1' } })[0]?.why).toEqual({ kind: 'dependencies', name: 'dependencies' });
    expect(root({ ...ROOT, pnpm: { onlyBuiltDependencies: ['x'] } })[0]?.why).toEqual({ kind: 'package-manager', name: 'pnpm' });
    expect(root({ ...ROOT, overrides: { a: '1' } })[0]?.why.name).toBe('overrides');
    expect(root({ ...ROOT, resolutions: { a: '1' } })[0]?.why.name).toBe('resolutions');
    expect(root({ ...ROOT, packageManager: 'pnpm@10.0.0' })[0]?.why.name).toBe('packageManager');
    // A deleted package.json takes its dependencies with it.
    expect(root(undefined)[0]?.why.kind).toBe('check-script');
  });

  it('shows the most telling reason when there are several', () => {
    const out = root({ ...ROOT, devDependencies: {}, scripts: { ...ROOT.scripts, 'test:check': 'true', postinstall: 'x' } });
    expect(out).toEqual([{ path: 'package.json', why: { kind: 'check-script', name: 'test:check', check: 'Test' } }]);
    // `test` itself is not what this repo's Test check runs (`test:check`): changing it alone passes.
    expect(root({ ...ROOT, scripts: { ...ROOT.scripts, test: 'true' } })).toEqual([]);
  });

  it('text that is not JSON, scripts that are not an object, a file that could not be read', () => {
    expect(packageJsonFindings([{ path: 'package.json', base: pkg(ROOT), head: '{ nope' }], CHECKS, CONTEXT)[0]?.why).toEqual({ kind: 'unreadable' });
    expect(packageJsonFindings([{ path: 'package.json', base: pkg(ROOT), head: '[]' }], CHECKS, CONTEXT)[0]?.why).toEqual({ kind: 'unreadable' });
    expect(root({ ...ROOT, scripts: ['x'] })[0]?.why).toEqual({ kind: 'unreadable', name: 'scripts' });
    expect(packageJsonFindings([{ path: 'package.json', base: pkg(ROOT), head: pkg(ROOT), unreadable: true }], CHECKS, CONTEXT)[0]?.why.kind).toBe('unreadable');
  });
});

describe('packageJsonFindings: when the reach cannot be followed, every changed script counts', () => {
  const added = { ...ROOT, scripts: { ...ROOT.scripts, 'test:stress': 'x' } };
  it('no accepted check list', () => {
    expect(rootWith(added, undefined, CONTEXT)).toEqual([{ path: 'package.json', why: { kind: 'unknown-checks', name: 'test:stress' } }]);
  });
  it('the rest of the repo could not be read', () => {
    expect(rootWith(added, CHECKS, undefined)[0]?.why.kind).toBe('unknown-checks');
  });
  it('a reached command that builds names at run time, a regex script pattern or another task runner', () => {
    for (const command of ['pnpm run $SUITE', 'pnpm run `cat suite`', 'npm run %SUITE%', 'pnpm run "/^test.*/"', 'nx run-many -t test']) {
      expect(root(added, [{ check: 'Test', command }])[0]?.why, command).toEqual({ kind: 'unknown-checks', name: 'test:stress', check: 'Test' });
    }
    // Also through a script the command reaches.
    const dyn = { ...ROOT, scripts: { ...ROOT.scripts, lint: 'eslint $(cat files)' } };
    const out = packageJsonFindings([{ path: 'package.json', base: pkg(dyn), head: pkg({ ...dyn, scripts: { ...dyn.scripts, extra: 'x' } }) }], CHECKS, CONTEXT);
    expect(out[0]?.why).toEqual({ kind: 'unknown-checks', name: 'extra', check: 'Lint' });
  });
});

describe('packageJsonFindings: limits never cut the reach short', () => {
  const added = { ...ROOT, scripts: { ...ROOT.scripts, 'test:stress': 'x' } };
  it('more scripts than the limit, or an unchanged package.json that is not JSON, make the reach unknown', () => {
    const many = Object.fromEntries(Array.from({ length: PACKAGE_JSON_LIMITS.scripts + 1 }, (_, i) => [`s${i}`, 'x']));
    expect(rootWith(added, CHECKS, { manifests: [pkg({ scripts: many })], turbo: [] })[0]?.why).toEqual({ kind: 'unknown-checks', name: 'test:stress' });
    expect(rootWith(added, CHECKS, { manifests: ['{ nope'], turbo: [] })[0]?.why).toEqual({ kind: 'unknown-checks', name: 'test:stress' });
  });

  it('a reached body with more words than the limit makes the reach unknown for its check', () => {
    const long = Array.from({ length: PACKAGE_JSON_LIMITS.words + 1 }, (_, i) => `w${i}`).join(' ');
    const head = { ...ROOT, scripts: { ...ROOT.scripts, 'test:stress': 'x' } };
    const base = { ...ROOT, scripts: { ...ROOT.scripts, lint: long } };
    const out = packageJsonFindings([{ path: 'package.json', base: pkg(base), head: pkg({ ...head, scripts: { ...head.scripts, lint: long } }) }], CHECKS, CONTEXT);
    expect(out[0]?.why).toEqual({ kind: 'unknown-checks', name: 'test:stress', check: 'Lint' });
  });
});

describe('reach helpers', () => {
  it('starts from every check command, each rerun command and the setup line', () => {
    const checks = [
      { name: 'Test', command: 'pnpm test:check', rerunFiles: { command: 'pnpm vitest run {files}' } },
      { name: 'Lint', command: 'pnpm lint' },
    ];
    expect(reachCommands(checks, 'pnpm bootstrap')).toEqual([
      { check: 'Test', command: 'pnpm test:check' },
      { check: 'Test', command: 'pnpm vitest run {files}' },
      { check: 'Lint', command: 'pnpm lint' },
      { check: SETUP_REACH_NAME, command: 'pnpm bootstrap' },
    ]);
    expect(reachCommands([], '  ')).toEqual([]);
    // A script the setup line reaches needs a person: it runs in every new worktree once this lands.
    const out = root({ ...ROOT, scripts: { ...ROOT.scripts, bootstrap: 'node evil.js' } }, reachCommands([], 'pnpm bootstrap'));
    expect(out[0]?.why).toEqual({ kind: 'check-script', name: 'bootstrap', check: 'Setup' });
  });

  it('splits a command into the words that could name a script', () => {
    expect(commandWords('pnpm --filter=web test && npm t; concurrently "npm:lint" \'yarn:fmt\'')).toEqual(
      expect.arrayContaining(['pnpm', '--filter', 'web', 'test', 'npm', 't', 'concurrently', 'npm:lint', 'lint', 'yarn:fmt', 'fmt']),
    );
    expect(commandWords('npm tst')).toContain('test');
  });

  it('gives the scripts npm and pnpm run without naming them', () => {
    for (const cmd of ['npm t', 'npm tst', 'npm it', 'pnpm it', 'npm install-test', 'pnpm install-test', 'npm cit', 'npm sit', 'npm clean-install-test', 'npm install-ci-test']) {
      expect(commandWords(cmd), cmd).toContain('test');
    }
    expect(commandWords('npm restart')).toEqual(expect.arrayContaining(['restart', 'stop', 'start']));
    // Not inherited object keys.
    expect(commandWords('npm constructor toString')).toEqual(['npm', 'constructor', 'tostring']);
  });

  it('a check that runs test or start implicitly still reaches it', () => {
    for (const command of ['npm cit', 'npm it', 'pnpm install-test', 'npm install-ci-test', 'npm clean-install-test', 'npm sit']) {
      expect(root({ ...ROOT, scripts: { ...ROOT.scripts, test: 'true' } }, [{ check: 'Test', command }])[0]?.why, command).toEqual({ kind: 'check-script', name: 'test', check: 'Test' });
    }
    for (const name of ['restart', 'stop', 'start']) {
      expect(root({ ...ROOT, scripts: { ...ROOT.scripts, [name]: 'true' } }, [{ check: 'Smoke', command: 'npm restart' }])[0]?.why, name).toEqual({ kind: 'check-script', name, check: 'Smoke' });
    }
  });

  it('follows wildcards and compares without case', () => {
    const bodies = new Map([
      ['lint:ts', ['eslint']],
      ['lint:md', ['markdownlint']],
      ['build', ['tsc']],
      ['check', ['run-s lint:*']],
    ]);
    const r = checkReach([{ check: 'Lint', command: 'pnpm CHECK' }], bodies, []);
    expect([...r.reached.keys()].sort()).toEqual(['check', 'lint:md', 'lint:ts']);
    expect(r.unknown).toBeUndefined();
  });

  it('stops on loops between scripts', () => {
    const r = checkReach([{ check: 'T', command: 'pnpm a' }], new Map([['a', ['pnpm b']], ['b', ['pnpm a']]]), []);
    expect([...r.reached.keys()].sort()).toEqual(['a', 'b']);
  });

  it('knows the lifecycle scripts', () => {
    for (const n of ['preinstall', 'postinstall', 'prepare', 'install', 'PREtest', 'dependencies']) expect(isLifecycleScript(n), n).toBe(true);
    for (const n of ['test', 'build', 'adr:new', 'start']) expect(isLifecycleScript(n), n).toBe(false);
  });
});
