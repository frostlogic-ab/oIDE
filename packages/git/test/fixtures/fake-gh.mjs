// A stand-in for the GitHub CLI in tests: `node fake-gh.mjs <gh args>`. What it answers comes from the
// JSON file named by FAKE_GH_SCENARIO: { auth, open, closed, view, repo, fail }. Every call is appended
// to `<scenario>.log` (one JSON array of args per line), so a test can check what oIDE asked gh.
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const file = process.env.FAKE_GH_SCENARIO;
const s = file ? JSON.parse(readFileSync(file, 'utf8')) : {};
if (file) appendFileSync(`${file}.log`, `${JSON.stringify(args)}\n`);
const out = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
const fail = (msg) => {
  process.stderr.write(msg);
  process.exit(1);
};

if (args[0] === '--version') out('gh version 2.60.0 (fake)\n');
else if (args[0] === 'auth' && args[1] === 'status') process.exit(s.auth === false ? 1 : 0);
else if (args[0] === 'issue' && args[1] === 'list') {
  if (s.fail) fail(s.fail);
  const state = args[args.indexOf('--state') + 1];
  out(state === 'closed' ? (s.closed ?? []) : (s.open ?? []));
} else if (args[0] === 'issue' && args[1] === 'view') {
  if (s.fail) fail(s.fail);
  if (!s.view) fail('GraphQL: Could not resolve to an issue');
  out(s.view);
} else if (args[0] === 'repo' && args[1] === 'view') {
  if (!s.repo) fail('no git remotes found');
  out({ url: s.repo });
} else fail(`fake gh: unknown command ${args.join(' ')}`);
