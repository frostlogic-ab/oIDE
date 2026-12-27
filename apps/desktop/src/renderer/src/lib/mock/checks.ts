/**
 * Measured checks (ADR 0033) for the dev mock bridge: each project's `.oide/checks.json`, the hash a
 * person accepted, and pretend runs that finish one check every second or so.
 * - oide: three checks, accepted.
 * - billing-api: two checks, accepted (Retry failed Stripe webhooks has a finished run whose Tests
 *   check is flaky: it timed out, then passed on the gate's rerun).
 * - docs-site: one check, not accepted (Review and Settings show the accept banner).
 */
import type { AgentSummary, ChecksRun, CommandInput, CommandName, CommandOutput, Project, ProjectCheck } from '@oide/protocol';

type Handlers = { [K in CommandName]?: (input: CommandInput<K>) => CommandOutput<K> | Promise<CommandOutput<K>> };

const check = (id: string, name: string, command: string, timeoutSec = 900): ProjectCheck => ({ id, name, command, timeoutSec });

const SEED: Record<string, ProjectCheck[]> = {
  oide: [check('typecheck', 'Typecheck', 'pnpm typecheck'), check('lint', 'Lint', 'pnpm lint'), check('tests', 'Tests', 'pnpm test', 1200)],
  'billing-api': [check('typecheck', 'Typecheck', 'pnpm run typecheck'), check('tests', 'Tests', 'pnpm run test')],
  'docs-site': [check('build', 'Build', 'pnpm build')],
};

/** Typical passing durations by check id (main keeps them in `checks:typical:<projectId>`): oIDE's Tests are slow. */
const TYPICAL: Record<string, Record<string, number>> = {
  oide: { typecheck: 25_000, lint: 18_000, tests: 5 * 60_000 },
  'billing-api': { typecheck: 9_000, tests: 40_000 },
};

/** A made-up but stable 64-hex hash of the list (main hashes the file's canonical JSON). */
export function mockChecksHash(checks: readonly ProjectCheck[]): string {
  const text = JSON.stringify(checks);
  let out = '';
  for (let round = 0; out.length < 64; round++) {
    let h = 0x811c9dc5 ^ round;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    out += h.toString(16).padStart(8, '0');
  }
  return out.slice(0, 64);
}

/** The sample run on the ready-for-review webhook agent (fixtures stay schema-checked by AgentSummary). */
export function sampleChecksRun(now: number): ChecksRun {
  return {
    state: 'done',
    trigger: 'submit',
    fingerprint: 'mock-fingerprint',
    startedAt: now - 3 * 60_000,
    finishedAt: now - 3 * 60_000 + 31_800,
    checks: [
      { id: 'typecheck', name: 'Typecheck', status: 'passed', exitCode: 0, durationMs: 8_400 },
      { id: 'tests', name: 'Tests', status: 'flaky', exitCode: 0, durationMs: 23_400, firstTry: { status: 'timed-out', durationMs: 900_000 } },
    ],
  };
}

const OUTPUT: Record<string, string> = {
  typecheck: '> tsc --noEmit -p tsconfig.json\n\nFound 0 errors.\n',
  lint: '> eslint .\n\n✔ No problems found.\n',
  tests: ' RUN  v3.2.4\n\n ✓ src/webhooks/retry.test.ts (12 tests) 184ms\n ✓ src/webhooks/deadLetter.test.ts (6 tests) 92ms\n\n Test Files  2 passed (2)\n      Tests  18 passed (18)\n',
  build: '> astro build\n\n built 48 pages in 6.2s\n',
};

/** The first try of a check the gate ran again (the sample's flaky Tests). */
const FIRST_TRY_OUTPUT =
  " RUN  v3.2.4\n\n ✓ src/webhooks/retry.test.ts (12 tests) 184ms\n ❯ src/webhooks/deadLetter.test.ts (6 tests)\n\n[oIDE] Stopped after 900 s (the check's timeout).\n";

export interface ChecksMockDeps {
  agents: Map<string, AgentSummary>;
  updateAgent: (id: string, patch: Partial<AgentSummary>) => AgentSummary;
  getProjects: () => Project[];
}

export function checksHandlers({ agents, updateAgent, getProjects }: ChecksMockDeps): Handlers {
  const lists = new Map<string, ProjectCheck[]>(Object.entries(structuredClone(SEED)));
  const accepted = new Map<string, string>(['oide', 'billing-api'].map((id) => [id, mockChecksHash(lists.get(id)!)]));
  /** `.oide/config.json` › `setup` by project (Settings › Projects › Setup command). */
  const setups = new Map<string, string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const project = (projectId: string) => {
    const p = getProjects().find((x) => x.id === projectId);
    if (!p) throw new Error(`[not_found] No project ${projectId}`);
    return p;
  };
  const agentOf = (agentId: string) => {
    const a = agents.get(agentId);
    if (!a) throw new Error(`[not_found] No agent ${agentId}`);
    return a;
  };

  /** Finish the next pending check of the agent's run, then schedule the one after. */
  const step = (agentId: string) => {
    const run = agents.get(agentId)?.checksRun;
    if (!run || (run.state !== 'running' && run.state !== 'queued')) return;
    const i = run.checks.findIndex((c) => c.status === 'running' || c.status === 'pending');
    if (i < 0) {
      updateAgent(agentId, { checksRun: { ...run, state: 'done', finishedAt: Date.now() } });
      timers.delete(agentId);
      return;
    }
    const checks = run.checks.map((c, j) =>
      j === i ? { ...c, status: 'passed' as const, exitCode: 0, durationMs: 900 + ((c.id.length * 1_337) % 4_000) } : j === i + 1 ? { ...c, status: 'running' as const } : c,
    );
    updateAgent(agentId, { checksRun: { ...run, state: 'running', checks } });
    timers.set(
      agentId,
      setTimeout(() => step(agentId), 1_000),
    );
  };

  return {
    'checks.forProject': ({ projectId }) => {
      const p = project(projectId);
      const checks = p.trusted ? (lists.get(projectId) ?? []) : [];
      const hash = mockChecksHash(checks);
      // Without a setup command, a mock project installs from its lockfile, like a pnpm repository.
      const own = setups.get(projectId);
      const setup = own ? { kind: 'declared' as const, command: own } : { kind: 'lockfile' as const, lockfile: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile --prefer-offline' };
      const known = Object.entries(TYPICAL[projectId] ?? {}).filter(([id]) => checks.some((c) => c.id === id));
      const typicalMs = p.trusted && known.length ? Object.fromEntries(known) : undefined;
      return {
        checks,
        trusted: p.trusted,
        accepted: checks.length === 0 || accepted.get(projectId) === hash,
        acceptedBefore: accepted.has(projectId),
        hash,
        exists: lists.has(projectId),
        errors: [],
        ...(p.trusted ? { setup } : {}),
        ...(typicalMs ? { typicalMs } : {}),
      };
    },
    'checks.accept': ({ projectId, hash }) => {
      if (!project(projectId).trusted) throw new Error('[forbidden] Checks never run in untrusted projects.');
      if (mockChecksHash(lists.get(projectId) ?? []) !== hash) throw new Error('[conflict] The checks changed since they were shown. Look at them again.');
      accepted.set(projectId, hash);
      return { ok: true as const };
    },
    'checks.save': ({ projectId, checks }) => {
      if (!project(projectId).trusted) throw new Error('[forbidden] Checks need a trusted project.');
      // The bridge parsed the input, so every timeout is set; the type is the raw input's.
      const list = checks.map((c) => ({ ...c, timeoutSec: c.timeoutSec ?? 900 }));
      lists.set(projectId, list);
      const hash = mockChecksHash(list);
      accepted.set(projectId, hash);
      return { hash };
    },
    'settings.saveProjectSetup': ({ projectId, setup }) => {
      if (!project(projectId).trusted) throw new Error('[forbidden] Trust this project before setting its setup command');
      if (setup === null) setups.delete(projectId);
      else setups.set(projectId, setup.trim());
      return { ok: true as const };
    },
    'checks.run': ({ agentId }) => {
      const a = agentOf(agentId);
      if (['starting', 'running', 'needs-permission'].includes(a.status)) throw new Error(`[conflict] ${a.title} is still working. Run the checks once it stops.`);
      if (a.workIn === 'project-folder' || a.workIn === 'artifact-folder' || a.artifactId) throw new Error('[conflict] Checks run in agent worktrees only.');
      const p = project(a.projectId);
      const list = lists.get(a.projectId) ?? [];
      if (!p.trusted) throw new Error('[forbidden] Checks never run in untrusted projects.');
      if (list.length === 0) throw new Error('[conflict] This project declares no checks.');
      if (accepted.get(a.projectId) !== mockChecksHash(list)) throw new Error("[forbidden] Accept the project's checks first.");
      clearTimeout(timers.get(agentId));
      updateAgent(agentId, {
        checksRun: { state: 'running', trigger: 'manual', startedAt: Date.now(), checks: list.map((c, i) => ({ id: c.id, name: c.name, status: i === 0 ? 'running' : 'pending' })) },
      });
      timers.set(
        agentId,
        setTimeout(() => step(agentId), 1_000),
      );
      return { ok: true as const };
    },
    'checks.cancel': ({ agentId }) => {
      const run = agentOf(agentId).checksRun;
      clearTimeout(timers.get(agentId));
      timers.delete(agentId);
      if (run && (run.state === 'queued' || run.state === 'running')) {
        const checks = run.checks.map((c) => (c.status === 'running' || c.status === 'pending' ? { ...c, status: 'cancelled' as const } : c));
        updateAgent(agentId, { checksRun: { ...run, state: 'cancelled', finishedAt: Date.now(), checks } });
      }
      return { ok: true as const };
    },
    'checks.output': ({ agentId, checkId }) => {
      const out = { text: OUTPUT[checkId] ?? `(mock) output of ${checkId}\n`, truncated: false };
      const c = agents.get(agentId)?.checksRun?.checks.find((x) => x.id === checkId);
      return c?.firstTry ? { ...out, first: { text: FIRST_TRY_OUTPUT, truncated: false } } : out;
    },
    'checks.setupOutput': () => ({ text: '(mock) pnpm install --frozen-lockfile --prefer-offline\nLockfile is up to date, resolution step is skipped\nDone in 2.1s\n', truncated: false }),
    // The pretend worktree never changes after a run.
    'checks.changed': () => ({ changed: false }),
    // The verification gate (ADR 0036): nothing in the mock changes a Verified worktree either.
    'verification.changed': () => ({ changed: false }),
    // No mock agent is held for a line alarm.
    'verification.rerunLine': () => ({ started: [], skipped: [] }),
  };
}
