import { FLOW_STAGES, GATE_BATCH_FAILED, landingTotalMs, LANDING_STATES, LOCAL_LANDING_HOLDS, type BoardFlow, type FlowGateBatch, type FlowGateBatches, type FlowLanding, type FlowLandings, type FlowNumbers, type FlowStage, type FlowStages, type FlowWaitTotal, type UsageFlow, type UsageFlowWeek } from '@oide/protocol';
import type { FlowEvent } from '@oide/store';

/**
 * The Flow numbers of the Usage screen and the board header, from `flow_events` (FlowRepo): lead time,
 * working and waiting time, first-pass yield, fix rounds, outcome, tokens per merged change, submit → checks done,
 * what gate batches cost (check runs per submission, how often they failed), and per project how long Verified work
 * took to land through the merge queue, and where each project's lead time went, stage by stage. Pure:
 * the store is read by `usage-stats.ts`. Local only; nothing here is ever sent (wiki screen-usage.md).
 */

const DAY_MS = 86_400_000;

/** One agent's trail, read once. */
export interface Trail {
  agentId: string;
  projectId: string;
  startedAt?: number;
  /** A person approved the card it was started on (ADR 0037). */
  approvedAt?: number;
  mergedAt?: number;
  tokens?: number;
  /** The landing queue made that merge: where its time from Verified went. */
  landing?: FlowLanding;
  discardedAt?: number;
  /** Archived without a merge or a discard (done, or by hand). */
  closedAt?: number;
  /** The last submit at or before the merge. */
  lastSubmitAt?: number;
  /** Time work waited for a person: ready (submit or gate end) → feedback or merge. */
  waits: Array<{ end: number; ms: number }>;
  /** `verified` only for `gate_verified` (needs-person work is never Verified, ADR 0035). */
  gateEnds: Array<{ at: number; verified: boolean; rounds: number; version?: string; list?: string }>;
  /** Gate check runs that ended with flaky checks: when, and how many. */
  flaky: Array<{ at: number; count: number }>;
  /** Rounds on check failures not caused by the branch (`not_branch`): when. */
  notBranch: number[];
  /** Times it went over its budget per card (each Continue gives it one more). */
  budgetHits: number[];
  /** Its worktree setups (`setup`): when each ended, and how long it took. */
  setups: Array<{ at: number; ms: number }>;
  /** Its gate checks runs that answered (`checks_done`): when, and how long since the submit before it. */
  checked: Array<{ at: number; ms: number }>;
  /** Gate batches it was the first member of (`gate_batch`). */
  batches: Array<FlowGateBatch & { at: number }>;
  /** Timed waits inside its sessions: for a running slot (`slot_wait`), for a review (`review_done`), for a person's answer (`asked`). */
  slotWaits: Array<{ at: number; ms: number }>;
  reviews: Array<{ at: number; ms: number }>;
  asks: Array<{ at: number; ms: number }>;
  /** A gate end that needed a person (needs a person, or handed over) → the feedback or merge that answered it. */
  personWaits: Array<{ from: number; to: number }>;
  /**
   * A wait for a person nothing answered: cut by the discard or archive (`to`), or still open at the end of the trail.
   * Only past runs on the Autopilot line read it (`stagesOf` with `until`); Usage › Flow's numbers never do.
   */
  personOpen?: { from: number; to?: number };
  boards: Set<string>;
}

/** Events grouped per agent (`events` oldest first per agent, as FlowRepo returns them). */
export function trails(events: readonly FlowEvent[]): Trail[] {
  const by = new Map<string, FlowEvent[]>();
  for (const e of events) {
    let list = by.get(e.agentId);
    if (!list) by.set(e.agentId, (list = []));
    list.push(e);
  }
  const out: Trail[] = [];
  for (const [agentId, list] of by) {
    list.sort((a, b) => a.at - b.at);
    const t: Trail = { agentId, projectId: list[0]!.projectId, waits: [], gateEnds: [], flaky: [], notBranch: [], budgetHits: [], setups: [], checked: [], batches: [], slotWaits: [], reviews: [], asks: [], personWaits: [], boards: new Set() };
    let readyAt: number | undefined;
    /** The last submit no gate checks run answered yet. */
    let submitAt: number | undefined;
    /** The first gate end that needed a person, not answered yet by feedback or a merge. */
    let personAt: number | undefined;
    for (const e of list) {
      switch (e.kind) {
        case 'started':
          t.startedAt ??= e.at;
          break;
        case 'card_started':
          if (e.boardId) t.boards.add(e.boardId);
          break;
        case 'card_approved':
          if (e.boardId) t.boards.add(e.boardId);
          if (t.approvedAt === undefined || e.at < t.approvedAt) t.approvedAt = e.at;
          break;
        case 'submitted':
          readyAt = e.at;
          submitAt = e.at;
          if (t.mergedAt === undefined) t.lastSubmitAt = e.at;
          break;
        case 'gate_verified':
        case 'gate_needs_person':
        case 'gate_failed':
          readyAt = e.at;
          // Waits for a person from the first gate end that needed one until the feedback or the merge, whatever came between.
          if (e.kind !== 'gate_verified') personAt ??= e.at;
          t.gateEnds.push({ at: e.at, verified: e.kind === 'gate_verified', rounds: e.value ?? 0, ...(e.oideVersion ? { version: e.oideVersion } : {}), ...(e.checksList ? { list: e.checksList } : {}) });
          break;
        case 'feedback_sent':
        case 'merged':
          if (readyAt !== undefined && e.at >= readyAt) t.waits.push({ end: e.at, ms: e.at - readyAt });
          if (personAt !== undefined && e.at >= personAt) t.personWaits.push({ from: personAt, to: e.at });
          readyAt = undefined;
          personAt = undefined;
          if (e.kind === 'merged' && t.mergedAt === undefined) {
            t.mergedAt = e.at;
            if (e.value !== undefined) t.tokens = e.value;
            if (e.landing) t.landing = e.landing;
          }
          break;
        case 'discarded':
          if (personAt !== undefined && t.mergedAt === undefined) t.personOpen ??= { from: personAt, to: e.at };
          t.discardedAt ??= e.at;
          readyAt = undefined;
          personAt = undefined;
          break;
        case 'archived':
          if (personAt !== undefined && t.mergedAt === undefined) t.personOpen ??= { from: personAt, to: e.at };
          t.closedAt ??= e.at;
          readyAt = undefined;
          personAt = undefined;
          break;
        case 'budget_hit':
          t.budgetHits.push(e.at);
          break;
        case 'checks_flaky':
          if ((e.value ?? 0) > 0) t.flaky.push({ at: e.at, count: e.value! });
          break;
        case 'not_branch':
          t.notBranch.push(e.at);
          break;
        case 'setup':
          t.setups.push({ at: e.at, ms: e.value ?? 0 });
          break;
        case 'checks_done':
          // A run after its answer (a rerun by hand on the same submission) is not the submit's wait.
          if (submitAt !== undefined && e.at >= submitAt) t.checked.push({ at: e.at, ms: e.at - submitAt });
          submitAt = undefined;
          break;
        case 'gate_batch':
          if (e.gateBatch) t.batches.push({ ...e.gateBatch, at: e.at });
          break;
        case 'slot_wait':
          t.slotWaits.push({ at: e.at, ms: e.value ?? 0 });
          break;
        case 'review_done':
          t.reviews.push({ at: e.at, ms: e.value ?? 0 });
          break;
        case 'asked':
          t.asks.push({ at: e.at, ms: e.value ?? 0 });
          break;
        case 'pr_opened':
        case 'sent_back':
          break;
      }
    }
    if (personAt !== undefined && t.mergedAt === undefined) t.personOpen ??= { from: personAt };
    out.push(t);
  }
  return out;
}

/** Nearest-rank percentile of sorted values (p in 0..1). */
function rank(sorted: readonly number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

function spread(values: number[]): { median: number; p90: number; n: number } | undefined {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b);
  return { median: rank(s, 0.5), p90: rank(s, 0.9), n: s.length };
}

/** Gate batches summed: runs per submission counts the runs of every batch, and the submissions of those not cancelled (their members are batched again). */
function addBatch(n: FlowGateBatches, b: FlowGateBatch): void {
  n.batches++;
  n.runs += b.runs;
  if (b.outcome !== 'cancelled') n.submissions += b.size;
  if (b.outcome === 'cancelled' || b.outcome === 'fell_back') return;
  n.answered++;
  if (GATE_BATCH_FAILED.includes(b.outcome)) n.failed++;
}

const noBatches = (): FlowGateBatches => ({ batches: 0, submissions: 0, runs: 0, answered: 0, failed: 0 });

/** Lead time of a merged trail: from the person's approval, or (without a card) from its start. */
function leadOf(t: Trail): { ms: number; fromApproval: boolean } | undefined {
  if (t.mergedAt === undefined) return undefined;
  const from = t.approvedAt ?? t.startedAt;
  if (from === undefined || from > t.mergedAt) return undefined;
  return { ms: t.mergedAt - from, fromApproval: t.approvedAt !== undefined };
}

/** How many waits, their median and their sum; undefined for none. */
function waitTotal(values: number[]): FlowWaitTotal | undefined {
  const s = spread(values);
  return s && { n: s.n, medianMs: s.median, totalMs: values.reduce((a, b) => a + b, 0) };
}

/** The numbers of a set of trails over `[since, until]`. */
export function flowNumbers(list: readonly Trail[], since: number, until: number): FlowNumbers {
  const inRange = (ts: number | undefined): ts is number => ts !== undefined && ts >= since && ts <= until;
  const outcome = { merged: 0, discarded: 0, closed: 0, open: 0 };
  const lead: number[] = [];
  let fromApproval = 0;
  const working: number[] = [];
  const waiting: number[] = [];
  const tokens: number[] = [];
  const rounds = [0, 0, 0, 0];
  let gated = 0;
  let firstPass = 0;
  let shipped = 0;
  let flaky = 0;
  let notBranch = 0;
  let budgetHits = 0;
  const checked: number[] = [];
  const batches = noBatches();
  const slotWaits: number[] = [];
  const reviews: number[] = [];
  const asks: number[] = [];
  for (const t of list) {
    for (const c of t.checked) if (inRange(c.at)) checked.push(c.ms);
    for (const w of t.slotWaits) if (inRange(w.at)) slotWaits.push(w.ms);
    for (const w of t.reviews) if (inRange(w.at)) reviews.push(w.ms);
    for (const w of t.asks) if (inRange(w.at)) asks.push(w.ms);
    for (const b of t.batches) if (inRange(b.at)) addBatch(batches, b);
    if (t.budgetHits.some(inRange)) budgetHits++;
    if (inRange(t.startedAt)) {
      if (t.mergedAt !== undefined) outcome.merged++;
      else if (t.discardedAt !== undefined) outcome.discarded++;
      else if (t.closedAt !== undefined) outcome.closed++;
      else outcome.open++;
    }
    if (inRange(t.mergedAt)) {
      shipped++;
      const l = leadOf(t);
      if (l) {
        lead.push(l.ms);
        if (l.fromApproval) fromApproval++;
      }
      if (t.startedAt !== undefined && t.lastSubmitAt !== undefined && t.lastSubmitAt >= t.startedAt) working.push(t.lastSubmitAt - t.startedAt);
      if (t.tokens !== undefined) tokens.push(t.tokens);
    }
    for (const w of t.waits) if (inRange(w.end)) waiting.push(w.ms);
    for (const g of t.gateEnds) {
      if (!inRange(g.at)) continue;
      gated++;
      if (g.verified && g.rounds === 0) firstPass++;
      rounds[Math.min(3, g.rounds)]!++;
    }
    for (const f of t.flaky) if (inRange(f.at)) flaky += f.count;
    for (const at of t.notBranch) if (inRange(at)) notBranch++;
  }
  const leadSpread = spread(lead);
  const workingSpread = spread(working);
  const waitingSpread = spread(waiting);
  const tokenSpread = spread(tokens);
  const checkedSpread = spread(checked);
  const slotWaitMs = waitTotal(slotWaits);
  const reviewMs = waitTotal(reviews);
  const askedMs = waitTotal(asks);
  return {
    outcome,
    shipped,
    ...(leadSpread ? { leadMs: { ...leadSpread, fromApproval } } : {}),
    ...(workingSpread ? { workingMs: workingSpread } : {}),
    ...(waitingSpread ? { waitingMs: waitingSpread } : {}),
    gated,
    firstPass,
    rounds,
    ...(budgetHits ? { budgetHits } : {}),
    ...(tokenSpread ? { tokensPerMerge: { median: tokenSpread.median, n: tokenSpread.n } } : {}),
    ...(flaky ? { flaky } : {}),
    ...(notBranch ? { notBranch } : {}),
    ...(checkedSpread ? { checkedMs: checkedSpread } : {}),
    ...(batches.batches ? { gateBatches: batches } : {}),
    ...(slotWaitMs ? { slotWaitMs } : {}),
    ...(reviewMs ? { reviewMs } : {}),
    ...(askedMs ? { askedMs } : {}),
  };
}

/** The queue landings of a set of trails over `[since, until]`: Verified → merged, and its parts summed. */
export function landingNumbers(list: readonly Trail[], since: number, until: number): FlowLandings | undefined {
  const landings = list.flatMap((t) => (t.landing && t.mergedAt !== undefined && t.mergedAt >= since && t.mergedAt <= until ? [t.landing] : []));
  const totalMs = spread(landings.map(landingTotalMs));
  if (!totalMs) return undefined;
  const out: FlowLandings = { totalMs, ms: {}, holds: {}, checkRuns: 0 };
  for (const l of landings) {
    for (const s of LANDING_STATES) if (l.ms[s]) out.ms[s] = (out.ms[s] ?? 0) + l.ms[s];
    for (const h of LOCAL_LANDING_HOLDS) if (l.holds[h]) out.holds[h] = (out.holds[h] ?? 0) + l.holds[h];
    out.checkRuns += l.checkRuns;
  }
  return out;
}

/** Stages that win where two overlap, first first; `working` is what none of them holds. */
const STAGE_PRIORITY: readonly Exclude<FlowStage, 'working'>[] = ['landing', 'waiting_for_you', 'slot_wait', 'setup', 'checks', 'review', 'before_start'];

/**
 * Where one merged trail's lead time went: milliseconds per stage, adding up to its lead time (absent: none in it).
 * Every stage is a set of spans, cut to approval (or start) → merge; an instant two stages share counts once, for the
 * first of `STAGE_PRIORITY`. An agent merged before the newer events existed simply has more under `working`.
 *
 * With `until` (past runs on the Autopilot line, for a trail that did not merge): approval (or start) → `until` instead,
 * its unanswered wait for a person counted up to then, and before the start running to then while it never
 * started. Usage › Flow never passes it.
 */
export function stagesOf(t: Trail, until?: number): Partial<Record<FlowStage, number>> | undefined {
  let from: number;
  let to: number;
  if (until === undefined) {
    const lead = leadOf(t);
    if (!lead) return undefined;
    to = t.mergedAt!;
    from = to - lead.ms;
  } else {
    const start = t.approvedAt ?? t.startedAt;
    if (start === undefined || start > until) return undefined;
    from = start;
    to = until;
  }
  const timed = (list: ReadonlyArray<{ at: number; ms: number }>) => list.map((x) => [x.at - x.ms, x.at] as const);
  const firstVerified = t.gateEnds.find((g) => g.verified && g.at <= to)?.at;
  const spans: Record<Exclude<FlowStage, 'working'>, ReadonlyArray<readonly [number, number]>> = {
    before_start: t.approvedAt !== undefined && (t.startedAt !== undefined || until !== undefined) ? [[t.approvedAt, t.startedAt ?? to]] : [],
    setup: timed(t.setups),
    slot_wait: timed(t.slotWaits),
    checks: timed(t.checked),
    review: timed(t.reviews),
    waiting_for_you: [...timed(t.asks), ...t.personWaits.map((w) => [w.from, w.to] as const), ...(until !== undefined && t.personOpen ? [[t.personOpen.from, t.personOpen.to ?? to] as const] : [])],
    landing: firstVerified !== undefined ? [[firstVerified, to]] : [],
  };
  // Cut every span to the lead time; the cut points split it into pieces each held by one stage at most.
  const cut: Array<{ stage: Exclude<FlowStage, 'working'>; a: number; b: number }> = [];
  const points = new Set([from, to]);
  for (const stage of STAGE_PRIORITY) {
    for (const [x, y] of spans[stage]) {
      const a = Math.max(from, x);
      const b = Math.min(to, y);
      if (b <= a) continue;
      cut.push({ stage, a, b });
      points.add(a).add(b);
    }
  }
  const sorted = [...points].sort((x, y) => x - y);
  const out: Partial<Record<FlowStage, number>> = {};
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!;
    const b = sorted[i]!;
    // `cut` is in priority order: the first span over the piece holds it.
    const stage = cut.find((c) => c.a <= a && c.b >= b)?.stage ?? 'working';
    out[stage] = (out[stage] ?? 0) + (b - a);
  }
  return out;
}

/** Where the lead time of the merges in `[since, until]` went: the mean per merged card in each stage. */
export function stageNumbers(list: readonly Trail[], since: number, until: number): FlowStages | undefined {
  const sums: Partial<Record<FlowStage, number>> = {};
  let n = 0;
  let lead = 0;
  for (const t of list) {
    if (t.mergedAt === undefined || t.mergedAt < since || t.mergedAt > until) continue;
    const parts = stagesOf(t);
    if (!parts) continue;
    n++;
    lead += leadOf(t)!.ms;
    for (const s of FLOW_STAGES) if (parts[s]) sums[s] = (sums[s] ?? 0) + parts[s];
  }
  if (!n) return undefined;
  const meanMs: FlowStages['meanMs'] = {};
  for (const s of FLOW_STAGES) if (sums[s]) meanMs[s] = sums[s] / n;
  return { n, leadMeanMs: lead / n, meanMs };
}

/** Whether a scope has anything to show (a project row with nothing is left out). */
function hasFlow(n: FlowNumbers): boolean {
  return n.shipped > 0 || n.gated > 0 || !!n.gateBatches || !!n.checkedMs || !!n.flaky || !!n.notBranch || !!n.budgetHits || n.outcome.merged + n.outcome.discarded + n.outcome.closed + n.outcome.open > 0 || !!n.waitingMs || !!n.slotWaitMs || !!n.reviewMs || !!n.askedMs;
}

/** `YYYY-MM-DD` of a local day number. */
const dayDate = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);

export interface UsageFlowInput {
  events: readonly FlowEvent[];
  /** First local day of the range and today (local day numbers), and the local UTC offset. */
  sinceDay: number;
  today: number;
  offsetMs: number;
  now: number;
  projects: ReadonlyArray<{ id: string; name: string }>;
  /** Count only the gate ends this oIDE version ran, and only the agents with one of them in the range. */
  oideVersion?: string;
}

/** Newest version first (`0.42.10` after `0.42.9`); gate ends without a version last. */
function byVersion(a: string | undefined, b: string | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  const pa = a.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : -1));
  const pb = b.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : -1));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] ?? -1) - (pa[i] ?? -1);
    if (d) return d;
  }
  return b.localeCompare(a);
}

/** Gate ends in `[since, until]` split by `key` (oIDE version, or checks list). */
function gateSplit(list: readonly Trail[], since: number, until: number, key: (g: Trail['gateEnds'][number]) => string | undefined): Map<string | undefined, { gated: number; firstPass: number }> {
  const out = new Map<string | undefined, { gated: number; firstPass: number }>();
  for (const t of list) {
    for (const g of t.gateEnds) {
      if (g.at < since || g.at > until) continue;
      const k = key(g);
      let n = out.get(k);
      if (!n) out.set(k, (n = { gated: 0, firstPass: 0 }));
      n.gated++;
      if (g.verified && g.rounds === 0) n.firstPass++;
    }
  }
  return out;
}

/**
 * The trails as one oIDE version saw them: only the gate ends it ran, and only the agents that have one in
 * `[since, until]` (their merges, waits and lead times then belong to that version's work).
 */
function onVersion(list: readonly Trail[], version: string, since: number, until: number): Trail[] {
  const out: Trail[] = [];
  for (const t of list) {
    const gateEnds = t.gateEnds.filter((g) => g.version === version);
    if (gateEnds.some((g) => g.at >= since && g.at <= until)) out.push({ ...t, gateEnds });
  }
  return out;
}

/**
 * Weeks of the range, Monday first (the first one starts on the range's first day): the merges and
 * gate ends and flaky checks of each, and the time agent setups took, for the Flow charts.
 */
function flowWeeks(list: readonly Trail[], input: UsageFlowInput): UsageFlowWeek[] {
  const { sinceDay, today, offsetMs } = input;
  const dayOf = (ts: number) => Math.floor((ts + offsetMs) / DAY_MS);
  // 1970-01-01 was a Thursday: (day + 3) % 7 is 0 on Mondays.
  const weekOf = (day: number) => Math.max(sinceDay, day - ((((day + 3) % 7) + 7) % 7));
  const starts: number[] = [];
  for (let d = sinceDay; d <= today; d++) if (d === sinceDay || weekOf(d) === d) starts.push(d);
  const index = new Map(starts.map((d, i) => [d, i]));
  const weeks = starts.map(() => ({ leads: [] as number[], setups: [] as number[], merged: 0, gated: 0, firstPass: 0, flaky: 0, notBranch: 0, batches: noBatches() }));
  const at = (ts: number) => {
    const d = dayOf(ts);
    if (d < sinceDay || d > today) return undefined;
    return weeks[index.get(weekOf(d))!];
  };
  for (const t of list) {
    if (t.mergedAt !== undefined) {
      const w = at(t.mergedAt);
      if (w) {
        w.merged++;
        const l = leadOf(t);
        if (l) w.leads.push(l.ms);
      }
    }
    for (const g of t.gateEnds) {
      const w = at(g.at);
      if (!w) continue;
      w.gated++;
      if (g.verified && g.rounds === 0) w.firstPass++;
    }
    for (const f of t.flaky) {
      const w = at(f.at);
      if (w) w.flaky += f.count;
    }
    for (const ts of t.notBranch) {
      const w = at(ts);
      if (w) w.notBranch++;
    }
    for (const x of t.setups) {
      const w = at(x.at);
      if (w) w.setups.push(x.ms);
    }
    for (const b of t.batches) {
      const w = at(b.at);
      if (w) addBatch(w.batches, b);
    }
  }
  return starts.map((d, i) => {
    const w = weeks[i]!;
    const s = spread(w.leads);
    const setup = spread(w.setups);
    return {
      start: dayDate(d),
      merged: w.merged,
      ...(s ? { leadMs: s.median } : {}),
      gated: w.gated,
      firstPass: w.firstPass,
      ...(w.flaky ? { flaky: w.flaky } : {}),
      ...(w.notBranch ? { notBranch: w.notBranch } : {}),
      ...(setup ? { setup: { n: setup.n, medianMs: setup.median, totalMs: w.setups.reduce((a, b) => a + b, 0) } } : {}),
      ...(w.batches.batches ? { gateBatches: w.batches } : {}),
    };
  });
}

/** The `flow` part of `usage.stats`: overall, per week and per project. Undefined when the range has no flow at all. */
export function buildUsageFlow(input: UsageFlowInput): UsageFlow | undefined {
  const since = input.sinceDay * DAY_MS - input.offsetMs;
  const all = trails(input.events);
  // Every version's gate ends, before the filter: the choices a person can filter by.
  const versions = [...gateSplit(all, since, input.now, (g) => g.version)]
    .sort(([a], [b]) => byVersion(a, b))
    .map(([version, n]) => ({ ...(version ? { version } : {}), ...n }));
  const filtered = input.oideVersion !== undefined;
  const list = filtered ? onVersion(all, input.oideVersion!, since, input.now) : all;
  const overall = flowNumbers(list, since, input.now);
  // A filter that matches nothing still answers (with zeros), so the screen can keep its picker.
  if (!hasFlow(overall) && !filtered) return undefined;
  const checksLists = [...gateSplit(list, since, input.now, (g) => g.list)]
    .sort(([a, x], [b, y]) => y.gated - x.gated || (a === undefined ? 1 : b === undefined ? -1 : a.localeCompare(b)))
    .map(([l, n]) => ({ ...(l ? { list: l } : {}), ...n }));
  const names = new Map(input.projects.map((p) => [p.id, p.name]));
  const byProject = new Map<string | undefined, Trail[]>();
  for (const t of list) {
    const key = names.has(t.projectId) ? t.projectId : undefined;
    let l = byProject.get(key);
    if (!l) byProject.set(key, (l = []));
    l.push(t);
  }
  const projects: UsageFlow['projects'] = [];
  for (const [id, l] of byProject) {
    const n = flowNumbers(l, since, input.now);
    if (!hasFlow(n)) continue;
    const landings = landingNumbers(l, since, input.now);
    const stages = stageNumbers(l, since, input.now);
    const row = { ...n, ...(landings ? { landings } : {}), ...(stages ? { stages } : {}) };
    projects.push(id === undefined ? { name: 'Removed or unknown project', ...row } : { projectId: id, name: names.get(id)!, ...row });
  }
  projects.sort((a, b) => b.shipped - a.shipped || b.gated - a.gated || a.name.localeCompare(b.name));
  return {
    ...overall,
    weeks: flowWeeks(list, input),
    projects,
    ...(versions.length ? { versions } : {}),
    ...(checksLists.length ? { checksLists } : {}),
    ...(filtered ? { oideVersion: input.oideVersion } : {}),
  };
}

/** The board header's line: the board's cards merged since `since`, and their median lead time. */
export function buildBoardFlow(events: readonly FlowEvent[], boardId: string, since: number, now: number): BoardFlow {
  const leads: number[] = [];
  let shipped = 0;
  let approved = 0;
  for (const t of trails(events)) {
    if (!t.boards.has(boardId) || t.mergedAt === undefined || t.mergedAt < since || t.mergedAt > now) continue;
    shipped++;
    const l = leadOf(t);
    if (!l) continue;
    leads.push(l.ms);
    if (l.fromApproval) approved++;
  }
  const s = spread(leads);
  if (!s) return { shipped };
  return { shipped, medianLeadMs: s.median, leadFrom: approved === leads.length ? 'approval' : approved === 0 ? 'start' : 'mixed' };
}
