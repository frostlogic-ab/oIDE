import { AGENT_PROVIDER_LABELS, poolMembers, type AgentProvider, type PoolMember, type Settings, type SetupAnswers } from '@oide/protocol';
import { PICK_LABELS, poolCandidates, poolFor, poolFound, type PoolInfo } from '../autopilotPool';

/**
 * Which settings setup suggests from the answers of How you work (wiki setup.md › Suggested settings), each with its
 * reason. Pure, and only suggestions: nothing is saved until the person uses one.
 */

export type SuggestionId = 'provider' | 'reviewer' | 'max_running' | 'autopilot_pick' | 'keep_current' | 'focus' | 'bypass';

/** A `settings.update` patch. */
export type SettingsPatch = Record<string, unknown>;

export interface Suggestion {
  id: SuggestionId;
  /** What it suggests, as its badge says it: "on", "4", "Least usage". */
  want: string;
  /** The reason, taken from the answers. */
  why: string;
  /** The setting is there already, or goes further. */
  on: boolean;
  /** What using it saves. */
  patch: SettingsPatch;
}

export type SuggestionSettings = Pick<Settings, 'accounts' | 'spawn' | 'agents' | 'models' | 'claude'>;

/** Agents at once for someone whose agents work on their own: one slot stays free for the reviewer, three build. */
const MAX_RUNNING = 4;

/** Allow Bypass permissions on or off. Off also moves a Bypass default mode back to Auto, so no new agent starts in it. */
export function allowBypassPatch(claude: Settings['claude'], on: boolean): SettingsPatch {
  return { claude: { allowBypass: on, ...(!on && claude.defaultMode === 'bypassPermissions' ? { defaultMode: 'auto' } : {}) } };
}

/**
 * Autopilot's sign-ins for Least usage: the ones the person chose before when two or more of them are left, else every one
 * that can start an agent. Undefined with fewer than two, and until every CLI has answered.
 */
function leastUsagePool(settings: SuggestionSettings, info: PoolInfo): { pool: PoolMember[]; saved: boolean; all: boolean } | undefined {
  if (info.claude === undefined || info.codex === undefined || info.antigravity === undefined) return undefined;
  const usable = poolCandidates(settings, info).filter((c) => c.state !== 'cli_missing' && c.state !== 'signed_out');
  if (usable.length < 2) return undefined;
  const { pool } = settings.agents.autopilot;
  const kept = poolMembers({ ...settings, agents: { autopilot: { pool, pick: 'least_usage' } } }, poolFound(info));
  if (kept.length > 1) return { pool: kept, saved: true, all: kept.length >= usable.length };
  return { pool: poolFor(usable, usable.map((c) => c.key)), saved: false, all: true };
}

/** The suggestions for these answers, in the order setup shows them; the ones in use are `on`. */
export function suggestions(answers: SetupAnswers, settings: SuggestionSettings, info: PoolInfo): Suggestion[] {
  const { subs, work, land, care } = answers;
  const { agents, claude, models, spawn } = settings;
  // Without an answer: as for agents that work on their own.
  const auto = work === undefined || work === 'auto';
  const lasting = care === 'plan';
  const out: Suggestion[] = [];

  const first: AgentProvider | undefined = subs?.[0];
  if (first && !subs?.includes('claude'))
    out.push({
      id: 'provider',
      want: AGENT_PROVIDER_LABELS[first],
      why: `You use ${AGENT_PROVIDER_LABELS[first]}, and oIDE starts with Claude Code unless you say otherwise.`,
      on: subs?.includes(spawn.defaultProvider) ?? false,
      patch: { spawn: { defaultProvider: first } },
    });

  if (work !== 'one' && !lasting)
    out.push({
      id: 'reviewer',
      want: 'on',
      why: `${auto ? 'Autopilot works while you are away' : 'You run several agents at once'}, so a second agent reads each result before you do. It uses your plan.`,
      on: agents.verification.reviewer,
      patch: { agents: { verification: { reviewer: true } } },
    });

  if (auto && !lasting)
    out.push({
      id: 'max_running',
      want: String(MAX_RUNNING),
      why: `Autopilot keeps one slot free for the reviewer. With ${MAX_RUNNING}, three agents can still build.`,
      on: agents.maxRunning >= MAX_RUNNING,
      patch: { agents: { maxRunning: MAX_RUNNING } },
    });

  const least = auto ? leastUsagePool(settings, info) : undefined;
  if (least)
    out.push({
      id: 'autopilot_pick',
      want: PICK_LABELS.least_usage,
      why: `${least.all ? `You have ${least.pool.length} sign-ins` : `You chose ${least.pool.length} sign-ins for Autopilot`}. Each start goes to the one with the most room left in its plan.`,
      on: agents.autopilot.pick === 'least_usage' && least.saved,
      // Without its pool the pick does nothing: Autopilot would go on using Spawn's default.
      patch: { agents: { autopilot: { pool: least.pool, pick: 'least_usage' } } },
    });

  if (land === 'pull_request' || land === 'merge_main')
    out.push({
      id: 'keep_current',
      want: 'on',
      why: 'Your work lands while other branches wait. oIDE merges main into them when it merges cleanly, so they still fit.',
      on: agents.landing.keepCurrent,
      patch: { agents: { landing: { keepCurrent: true } } },
    });

  if (care === 'mistakes' || lasting) {
    const preset = lasting ? 'cheap' : 'quality';
    out.push({
      id: 'focus',
      want: lasting ? 'Cheap' : 'Quality',
      why: lasting ? 'You want your plan to last.' : 'You would rather spend more of your plan than miss a mistake.',
      on: models.defaultPresetId === preset,
      patch: { models: { defaultPresetId: preset } },
    });
  }

  if (care === 'mistakes')
    out.push({
      id: 'bypass',
      want: 'off',
      why: 'While this is on, an agent can be started that never asks you. Auto mode already approves the safe actions.',
      on: !claude.allowBypass,
      patch: allowBypassPatch(claude, false),
    });

  return out;
}

const isTree = (v: unknown): v is SettingsPatch => typeof v === 'object' && v !== null && !Array.isArray(v);

function merged(a: SettingsPatch, b: SettingsPatch): SettingsPatch {
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const before = out[key];
    out[key] = isTree(before) && isTree(value) ? merged(before, value) : value;
  }
  return out;
}

/** The one patch that uses all of these. */
export const patchOf = (list: readonly Suggestion[]): SettingsPatch => list.reduce<SettingsPatch>((patch, s) => merged(patch, s.patch), {});
