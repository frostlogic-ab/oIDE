import { countBucket, humanPathRules, matchChangedPaths, needsPersonFrom, packageJsonFindings, UNREADABLE_PATH, type AgentSummary, type CheckCommand, type HumanPathMatch, type HumanPathRule, type NeedsPerson, type Settings, type TelemetryEventName, type TelemetryEventProps } from '@oide/protocol';
import { humanPathChanges, samePath, type HumanPathChanges } from '@oide/git';

/**
 * Paths that always need a person (ADR 0035). At each submit_for_review of an agent that works in a
 * worktree, main checks its diff against the built-ins, the global list (Settings) and the project's
 * list (`.oide/config.json` read from the project's MAIN checkout, never from the agent's worktree)
 * and sets `AgentSummary.needsPerson`. A changed `package.json` needs a person only when it can run
 * code or weaken the checks (`packageJsonFindings`: dependencies, lifecycle scripts, scripts the
 * accepted `.oide/checks.json` reaches). Anything that goes wrong sets it too: a failure must end
 * "needs a person", never let the work pass as if nothing matched.
 */
export interface HumanPathsDeps {
  project(id: string): { path: string; trusted: boolean } | undefined;
  globalPatterns(): Settings['permissions']['humanPaths'];
  projectPatterns(projectPath: string, trusted: boolean): Promise<readonly string[] | undefined>;
  /**
   * The commands of the project's accepted `.oide/checks.json` (main checkout), or undefined when
   * there is no accepted list (untrusted, not accepted, unreadable): then every changed script counts.
   */
  checkCommands(projectId: string): Promise<readonly CheckCommand[] | undefined>;
  /** Changed paths and the package.json texts (`humanPathChanges` by default). */
  changes?: (worktree: string, baseRef: string) => Promise<HumanPathChanges>;
  set(agentId: string, info: NeedsPerson | undefined): void;
  track?: <K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>) => void;
  log?(message: string, detail?: unknown): void;
}

export class HumanPathsService {
  /** `review.submittedAt` last checked (or being checked) per agent. */
  private readonly checked = new Map<string, number>();
  /** Checks still running (each runs git in the agent's worktree). */
  private readonly running = new Set<Promise<unknown>>();
  /** The latest check per agent, for `verdictFor`. */
  private readonly latest = new Map<string, { at: number; result: Promise<NeedsPerson | undefined> }>();

  constructor(private readonly d: HumanPathsDeps) {}

  /** Feed every published summary; checks once per new submission. */
  observe(s: AgentSummary): void {
    const at = s.review?.submittedAt;
    // A reviewer agent (ADR 0034) reads the builder's branch; the builder carries the flag, not it.
    if (at === undefined || !s.worktreePath || !s.baseRef || s.reviewOf) return;
    if (this.checked.get(s.id) === at || s.needsPerson?.submittedAt === at) return;
    const result = this.check(s, at);
    this.latest.set(s.id, { at, result });
    const run = result.finally(() => this.running.delete(run));
    this.running.add(run);
  }

  /**
   * Whether this submission of the agent touches paths that always need a person, once its check
   * finished (the verification gate asks before it calls work Verified, ADR 0036). Starts the check
   * when the summary has not reached `observe` yet.
   */
  async verdictFor(s: AgentSummary): Promise<boolean> {
    const at = s.review?.submittedAt;
    if (at === undefined) return false;
    if (s.needsPerson?.submittedAt === at) return s.needsPerson.count > 0;
    let cur = this.latest.get(s.id);
    if (!cur || cur.at !== at) {
      this.observe(s);
      cur = this.latest.get(s.id);
    }
    if (!cur || cur.at !== at) return false;
    const r = await cur.result;
    return Boolean(r && r.count > 0);
  }

  /** Resolves once no check is running: a folder git still has open cannot be deleted on Windows. */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  forget(agentId: string): void {
    this.checked.delete(agentId);
    this.latest.delete(agentId);
  }

  /** The effective rules for a project: built-ins, then global, then the project's own. */
  async rules(projectId: string): Promise<HumanPathRule[]> {
    const p = this.d.project(projectId);
    const project = p ? await this.d.projectPatterns(p.path, p.trusted) : undefined;
    return humanPathRules(this.d.globalPatterns(), project);
  }

  async check(s: AgentSummary, submittedAt: number): Promise<NeedsPerson | undefined> {
    this.checked.set(s.id, submittedAt);
    let result: NeedsPerson | undefined;
    try {
      const p = this.d.project(s.projectId);
      // Working in the project folder itself: no branch of its own to land, nothing to gate.
      if (!p || !s.worktreePath || !s.baseRef || samePath(p.path, s.worktreePath)) return undefined;
      const rules = await this.rules(s.projectId);
      const { files, packageJsons, context } = await (this.d.changes ?? humanPathChanges)(s.worktreePath, s.baseRef);
      const pkg = packageJsons.length ? packageJsonFindings(packageJsons, await this.d.checkCommands(s.projectId), context) : [];
      result = needsPersonFrom(matchChangedPaths(files, rules, pkg), submittedAt);
    } catch (err) {
      this.d.log?.('paths that need a person: check failed', err);
      result = { count: 1, sample: [{ path: '', pattern: UNREADABLE_PATH, source: 'unreadable' }], submittedAt };
    }
    // A newer submission started its own check meanwhile: that one wins.
    if (this.checked.get(s.id) !== submittedAt) return result;
    this.d.set(s.id, result);
    if (result) {
      const has = (test: (m: HumanPathMatch) => boolean) => result.sample.some(test);
      const kind = (...kinds: string[]) => (m: HumanPathMatch) => m.source === 'package-json' && kinds.includes(m.why?.kind ?? '');
      this.d.track?.('needs_person_flagged', {
        files: countBucket(result.count),
        built_in: has((m) => m.source === 'built-in'),
        global: has((m) => m.source === 'global'),
        project: has((m) => m.source === 'project'),
        scripts: has(kind('check-script', 'unknown-checks', 'lifecycle')),
        dependencies: has(kind('dependencies', 'package-manager')),
        unreadable: has((m) => m.source === 'unreadable' || kind('unreadable')(m)),
      });
    }
    return result;
  }
}
