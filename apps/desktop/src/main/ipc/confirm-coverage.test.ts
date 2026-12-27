import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Commands, CONFIRM_COMMANDS } from '@oide/protocol';
import { OWN_DIALOGS } from './own-dialog.js';

/**
 * Confirmation coverage (ADR 0059, orchestrator.md › Every command): a command whose handler opens a confirmation
 * for the person must be in `CONFIRM_COMMANDS` (packages/protocol/src/orchestrator-approvals.ts), so the orchestrator
 * runs it through `oide_invoke` only after the approval countdown.
 *
 * - Handlers (main/handlers/*.ts) are read here: every `router.register('<command>', …)` whose body calls
 *   `confirmNative(` or a helper in the handlers that does (found to a fixed point: `confirmExecSettings`,
 *   `confirmChecks`, …) must be listed.
 * - Elsewhere in main a native confirmation sits behind a service method, out of a handler's sight: each file's
 *   `confirmNative(` calls are counted against `SERVICE_CONFIRMS`, which names the commands that reach them. A new
 *   one fails here until it is added there, and its commands to `CONFIRM_COMMANDS`.
 * - A command that may skip the countdown because its own dialog asks (`OWN_DIALOGS`, main/ipc/own-dialog.ts) must be one
 *   of these: each command has a countdown or a proven native dialog. Which call skips it, and that none asks nothing, is
 *   tested in services/orchestrator-commands.test.ts.
 */

const MAIN = fileURLToPath(new URL('..', import.meta.url));

/** Native confirmations outside the handlers: how many `confirmNative(` calls each file has, and the commands that reach them. */
const SERVICE_CONFIRMS: Record<string, { calls: number; commands: string[]; why: string }> = {
  'services/extensions.ts': {
    calls: 4,
    commands: ['extensions.setEnabled', 'custom.probeCommand', 'custom.save', 'custom.importSelected', 'extensions.addFromGit', 'extensions.setSetting'],
    why: 'confirmFirstRun (turning an extension on), confirmCustom (CustomTools: probe, save, import), addFromGit and confirmCommandSetting (a setting that names an MCP server program)',
  },
  'services/extension-dialogs.ts': {
    calls: 1,
    commands: ['extensions.runCommand', 'extensions.runDeployTarget', 'extensions.runProjectCommand', 'extensions.runStatusAction'],
    why: "ctx.ui.confirm: an extension's host code asks the person, usually from one of its commands",
  },
  'services/core.ts': {
    calls: 2,
    commands: ['autopilot.setEnabled', 'schedules.save', 'schedules.setEnabled'],
    why: "Autopilot's confirmEnable and the schedules' confirmFirst",
  },
  'index.ts': { calls: 1, commands: [], why: 'a link the window navigates to (not a command)' },
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const rel = (p: string) => relative(MAIN, p).replace(/\\/g, '/');
const handlerFiles = sourceFiles(join(MAIN, 'handlers')).map((p) => ({ path: rel(p), text: readFileSync(p, 'utf8') }));

/** Top-level functions and consts of a file with their bodies (up to the next top-level declaration). */
function topLevel(text: string): Array<{ name: string; body: string }> {
  const re = /^(?:export )?(?:async )?(?:function\*? (\w+)|const (\w+)\s*=)/gm;
  const marks = [...text.matchAll(re)].map((m) => ({ name: (m[1] ?? m[2])!, at: m.index! }));
  return marks.map((m, i) => ({ name: m.name, body: text.slice(m.at, marks[i + 1]?.at ?? text.length) }));
}

/** Names of handler helpers that open a native confirmation, directly or through another one. */
function confirmingHelpers(): Set<string> {
  const decls = handlerFiles.flatMap((f) => topLevel(f.text)).filter((d) => !d.body.includes('router.register('));
  const names = new Set<string>(['confirmNative']);
  for (let grew = true; grew; ) {
    grew = false;
    for (const d of decls) {
      if (names.has(d.name)) continue;
      if ([...names].some((n) => new RegExp(`\\b${n}\\(`).test(d.body))) {
        names.add(d.name);
        grew = true;
      }
    }
  }
  return names;
}

/** Every registered command whose handler body opens a native confirmation. */
function confirmingHandlers(): string[] {
  const helpers = [...confirmingHelpers()];
  const out: string[] = [];
  for (const f of handlerFiles) {
    const starts = [...f.text.matchAll(/router\.register\('([A-Za-z0-9.]+)'/g)];
    starts.forEach((m, i) => {
      // Up to the next registration or the end of the registering function (a `}` in the first column).
      const end = Math.min(starts[i + 1]?.index ?? f.text.length, ...[f.text.indexOf('\n}', m.index!)].filter((x) => x >= 0));
      const body = f.text.slice(m.index!, end);
      if (helpers.some((h) => new RegExp(`\\b${h}\\(`).test(body))) out.push(m[1]!);
    });
  }
  return out;
}

describe('confirmation coverage: CONFIRM_COMMANDS', () => {
  it('lists every command whose handler opens a native confirmation', () => {
    const found = confirmingHandlers();
    // The scan finds the ones known today (it must keep working, not only pass on an empty list).
    expect(found).toEqual(expect.arrayContaining(['agents.deletePermanently', 'checks.accept', 'checks.save', 'settings.update', 'settings.saveCustomModel', 'shell.openLink']));
    const missing = found.filter((c) => !Object.hasOwn(CONFIRM_COMMANDS, c));
    expect(missing, `Add these to CONFIRM_COMMANDS (packages/protocol/src/orchestrator-approvals.ts): their handler asks the person to confirm`).toEqual([]);
  });

  it('accounts for every native confirmation outside the handlers, and lists the commands that reach them', () => {
    const counts: Record<string, number> = {};
    for (const p of sourceFiles(MAIN)) {
      const path = rel(p);
      if (path.startsWith('handlers/') || path.startsWith('security/')) continue;
      const n = (readFileSync(p, 'utf8').match(/\bconfirmNative\(/g) ?? []).length;
      if (n) counts[path] = n;
    }
    expect(counts, 'A native confirmation changed outside the handlers: update SERVICE_CONFIRMS in this test with the commands that reach it, and add them to CONFIRM_COMMANDS').toEqual(
      Object.fromEntries(Object.entries(SERVICE_CONFIRMS).map(([k, v]) => [k, v.calls])),
    );
    for (const { commands } of Object.values(SERVICE_CONFIRMS)) {
      for (const c of commands) {
        expect(Object.keys(Commands), c).toContain(c);
        expect(Object.hasOwn(CONFIRM_COMMANDS, c), `${c} reaches a native confirmation: add it to CONFIRM_COMMANDS`).toBe(true);
      }
    }
  });

  it('lets only a command with a proven native dialog skip its countdown', () => {
    const proven = new Set([...confirmingHandlers(), ...Object.values(SERVICE_CONFIRMS).flatMap((c) => c.commands)]);
    const skips = Object.keys(OWN_DIALOGS);
    expect(skips).toEqual(expect.arrayContaining(['checks.accept', 'settings.update']));
    for (const c of skips) {
      expect(Object.hasOwn(CONFIRM_COMMANDS, c), `${c} is not in CONFIRM_COMMANDS: it has no countdown to skip`).toBe(true);
      expect(proven.has(c), `${c} is in OWN_DIALOGS, but nothing it runs opens a native confirmation`).toBe(true);
    }
    // Their dialog does not tell the whole change, or only an extension's code knows whether it asks.
    const kept = [...proven].filter((c) => !Object.hasOwn(OWN_DIALOGS, c));
    expect(kept.sort()).toEqual(['custom.importSelected', 'extensions.runCommand', 'extensions.runDeployTarget', 'extensions.runProjectCommand', 'extensions.runStatusAction']);
  });

  it('covers what the card names: delete, archive, remove a worktree, merge, land, approve, discard, Bypass, permission rules, sign out, settings', () => {
    for (const c of [
      'artifacts.delete',
      'agents.archive',
      'agents.remove',
      'git.mergeLocal',
      'landing.revert',
      'artifacts.boardApprove',
      'git.discard',
      'files.discardChanges',
      'agents.spawn',
      'agents.setMode',
      'settings.saveProjectPermissions',
      'accounts.remove',
      'settings.update',
    ]) {
      expect(Object.hasOwn(CONFIRM_COMMANDS, c), c).toBe(true);
    }
  });
});
