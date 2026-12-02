#!/usr/bin/env node
// Flake guard: run the Vitest suite several times at once (optionally with a CPU hog beside it) and
// fail if any run has a failing test, or if the runs disagree on which tests ran and passed.
// Measured checks run `pnpm test` while other agents work, up to two runs at once; a test that only
// passes on an idle machine sends good work back through the gate. See docs/wiki/pages/testing.md.
//
//   pnpm test:stress                       two runs at once, once
//   pnpm test:stress --rounds 5            five rounds of two runs at once
//   pnpm test:stress --parallel 3 --hog 8  three runs at once, plus 8 busy-looping threads
//   pnpm test:stress --plain               plain `pnpm test` runs (without OIDE_CHECK_RUN=1)
//   pnpm test:stress -- packages/git       extra arguments go to `vitest run` (a filter, say)
//
// Each run gets OIDE_CHECK_RUN=1, the way ChecksService runs a project's checks, so the suite uses
// its check-run worker limit (vitest.config.ts); `--plain` leaves it out. Reports and each run's
// output go to a temp folder printed at the end.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir, availableParallelism } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function parseArgs(argv) {
  const opts = { parallel: 2, rounds: 1, hog: 0, checkRun: true, vitestArgs: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const num = (name) => {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v < 0) throw new Error(`${name} needs a whole number`);
      return v;
    };
    if (a === '--parallel') opts.parallel = Math.max(1, num(a));
    else if (a === '--rounds') opts.rounds = Math.max(1, num(a));
    else if (a === '--hog') opts.hog = num(a);
    else if (a === '--plain') opts.checkRun = false;
    else if (a === '--') {
      opts.vitestArgs.push(...argv.slice(i + 1));
      break;
    } else opts.vitestArgs.push(a);
  }
  return opts;
}

/** `{ "file > suite > test": status }` from a Vitest JSON report. */
export function outcomes(report) {
  const out = new Map();
  for (const file of report.testResults ?? []) {
    const rel = file.name.replace(/\\/g, '/').replace(root.replace(/\\/g, '/') + '/', '');
    // A file that failed to load has no assertions: count it as one failing entry.
    if ((file.assertionResults ?? []).length === 0 && file.status === 'failed') out.set(`${rel} > (file)`, 'failed');
    for (const t of file.assertionResults ?? []) out.set(`${rel} > ${t.fullName}`, t.status);
  }
  return out;
}

/** Tests that failed in any run, and tests whose outcome differs between runs. */
export function compare(runs) {
  const failed = new Set();
  const differ = new Set();
  const all = new Set(runs.flatMap((r) => [...r.keys()]));
  for (const name of all) {
    const seen = new Set(runs.map((r) => r.get(name) ?? 'missing'));
    if (seen.has('failed')) failed.add(name);
    if (seen.size > 1) differ.add(name);
  }
  return { failed: [...failed].sort(), differ: [...differ].sort(), total: all.size };
}

function startHog(threads) {
  const code = 'const { parentPort } = require("node:worker_threads"); let x = 0; parentPort.on("message", () => process.exit(0)); (function spin() { const end = Date.now() + 50; while (Date.now() < end) x += Math.sqrt(x + 1); setImmediate(spin); })();';
  return Array.from({ length: threads }, () => new Worker(code, { eval: true }));
}

function runVitest(outFile, vitestArgs, checkRun) {
  const bin = join(root, 'node_modules', 'vitest', 'vitest.mjs');
  return new Promise((done) => {
    const child = spawn(process.execPath, [bin, 'run', '--reporter=dot', '--reporter=json', `--outputFile.json=${outFile}`, ...vitestArgs], {
      cwd: root,
      env: checkRun ? { ...process.env, OIDE_CHECK_RUN: '1' } : { ...process.env, OIDE_CHECK_RUN: undefined },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // The whole output next to the report: errors outside a test (a worker that failed to start, an
    // unhandled rejection) are only there.
    const log = createWriteStream(outFile.replace(/.json$/, '.log'));
    let tail = '';
    const keep = (b) => {
      log.write(b);
      tail = (tail + b.toString()).slice(-4000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('close', (code) => log.end(() => done({ code, tail })));
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const dir = mkdtempSync(join(tmpdir(), 'oide-test-stress-'));
  const hogs = startHog(opts.hog);
  console.log(`test:stress: ${opts.rounds} round(s) of ${opts.parallel} parallel run(s)${opts.checkRun ? ' as check runs (OIDE_CHECK_RUN=1)' : ''}, ${opts.hog} hog thread(s), ${availableParallelism()} CPUs`);
  const flaky = new Map();
  let ok = true;
  try {
    for (let round = 1; round <= opts.rounds; round++) {
      const started = Date.now();
      const files = Array.from({ length: opts.parallel }, (_, i) => join(dir, `round${round}-run${i + 1}.json`));
      const results = await Promise.all(files.map((f) => runVitest(f, opts.vitestArgs, opts.checkRun)));
      const runs = [];
      for (const [i, r] of results.entries()) {
        if (!existsSync(files[i])) {
          ok = false;
          console.error(`round ${round} run ${i + 1}: no report (exit ${r.code})\n${r.tail}`);
          continue;
        }
        runs.push(outcomes(JSON.parse(readFileSync(files[i], 'utf8'))));
        if (r.code !== 0 && ![...runs.at(-1).values()].includes('failed')) {
          ok = false;
          console.error(`round ${round} run ${i + 1}: exit ${r.code} with no failing test\n${r.tail}`);
        }
      }
      const { failed, differ, total } = compare(runs);
      for (const name of new Set([...failed, ...differ])) flaky.set(name, (flaky.get(name) ?? 0) + 1);
      if (failed.length || differ.length) ok = false;
      console.log(`round ${round}: ${total} tests, ${failed.length} failed, ${differ.length} differ between runs (${Math.round((Date.now() - started) / 1000)} s)`);
    }
  } finally {
    for (const w of hogs) w.postMessage('stop');
  }
  if (flaky.size) {
    console.error('\nFailed or differed (rounds):');
    for (const [name, n] of [...flaky].sort()) console.error(`  ${n}x  ${name}`);
  }
  console.log(`\nReports: ${dir}`);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
