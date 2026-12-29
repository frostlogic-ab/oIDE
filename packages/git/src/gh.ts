import { execFile } from 'node:child_process';
import { parseIssueUrl } from '@oide/protocol';
import { z } from 'zod';
import { resolveTool } from './bin.js';

/**
 * Optional GitHub CLI wrapper used for PR state and "Open pull request". It uses the user's own
 * `gh` login; oIDE never reads gh's token. Everything returns `undefined` (and the UI hides PR
 * state) when `gh` is missing, signed out, or the repo has no GitHub remote.
 */

export interface PrInfo {
  /** `open`, `draft`, `closed` or `merged`. */
  state: string;
  number?: number;
  url?: string;
  /** Merge commit sha (merged PRs). */
  mergeCommit?: string;
  /** CI checks on the head commit, counted; absent when there are none. */
  checks?: PrChecks;
  /** GitHub's `mergeable`, lower-cased: `mergeable`, `conflicting` or `unknown` (still computing). */
  mergeable?: 'mergeable' | 'conflicting' | 'unknown';
  /** The PR's head commit. */
  headSha?: string;
  /** The branch the PR merges into. */
  baseBranch?: string;
  /**
   * GitHub's auto-merge on this PR (`autoMergeRequest`): `on`, with the method it will use. Absent when
   * unknown (a gh too old for the field): then oIDE never asks for auto-merge.
   */
  autoMerge?: { on: boolean; method?: MergeMethod };
}

/** How the forge merges a pull request (`gh pr merge --squash | --merge | --rebase`). */
export type MergeMethod = 'squash' | 'merge' | 'rebase';
export const MERGE_METHODS: readonly MergeMethod[] = ['squash', 'merge', 'rebase'];

/**
 * What a base branch requires before GitHub merges into it (classic branch protection and rulesets).
 * `protected`: at least one required status check or required approving review was found.
 * `unprotected`: the rules were read and require neither, so `gh pr merge --auto` would merge at once.
 * `unknown`: the rules could not be read (no rights, gh failed); `error` says why.
 */
export interface BranchRules {
  state: 'protected' | 'unprotected' | 'unknown';
  requiredChecks: number;
  requiredReviews: number;
  error?: string;
}

/** GitHub's status check rollup (check runs + commit statuses), counted. */
export interface PrChecks {
  /** `pending` while any check runs; else `failure` when one failed; else `success`. */
  state: 'pending' | 'success' | 'failure';
  total: number;
  /** Checks that finished (passed or failed). */
  completed: number;
  /** Finished checks that failed. */
  failed: number;
  /** The failed checks by name, with their details page (at most MAX_FAILING). */
  failing?: Array<{ name: string; url?: string }>;
}

/** How many failed checks a lookup names (the rest are only counted). */
export const MAX_FAILING = 20;

/** A lookup that tells "no PR for this branch" (`pr` undefined, no error) from a gh failure (`error`). */
export interface PrLookup {
  pr?: PrInfo;
  error?: string;
  /** gh is missing or signed out. */
  unavailable?: boolean;
}

const PR_FIELDS = 'state,number,url,isDraft,mergeCommit';
/** Asked for alongside the basics; a gh that rejects one of them gets the basics only. */
const EXTRA_FIELDS = 'statusCheckRollup,mergeable,headRefOid,baseRefName';
/**
 * Asked for with the basics when EXTRA_FIELDS were rejected: without the PR's head commit, a merged or
 * closed PR found by branch name cannot be told apart from an older agent's on a reused name
 * (`prHoldsBranch`), so it is never trusted. A gh that rejects this too gets the basics only.
 */
const HEAD_FIELD = 'headRefOid';
/** Asked for on top of EXTRA_FIELDS; a gh that rejects it still gets the others (auto-merge then stays unknown). */
const AUTO_MERGE_FIELD = 'autoMergeRequest';
/** gh's message for a branch without classic protection (`gh api …/protection`). */
const NOT_PROTECTED = /branch not protected/i;
/** gh's message for a `--json` field it does not know. */
const UNKNOWN_FIELD = /unknown json field/i;

/** gh's message when a branch has no pull request. */
const NO_PR = /no (open )?pull requests? found|could not find any pull requests/i;

export interface GhRun {
  stdout: string;
  stderr: string;
  code: number | null;
}
type Run = GhRun;

/** How long "gh is missing or signed out" is trusted before `available()` asks gh again. */
export const GH_UNAVAILABLE_TTL_MS = 15_000;

export class GhCli {
  /** Undefined: looked up on PATH at every run, because gh may be installed while oIDE runs. */
  private readonly bin: string | undefined;
  private readonly timeoutMs: number;
  /** The last answer of `available()`; `until` is set once gh said no. */
  private availableCache: { ok: Promise<boolean>; until?: number } | undefined;
  private readonly now: () => number;
  /** gh rejected one of EXTRA_FIELDS (older gh): PR lookups go without CI checks or mergeability. */
  private noRollup = false;
  /** gh rejected `autoMergeRequest` (older gh): PR lookups say nothing about auto-merge. */
  private noAutoMerge = false;
  /** gh rejected `headRefOid` too: PR lookups go with the basics only (no head commit). */
  private noHead = false;
  private readonly runner: ((args: string[], cwd?: string) => Promise<Run>) | undefined;

  /** Arguments put before every command (tests: `node fake-gh.mjs`). */
  private readonly prefix: string[];

  /** `run`: test seam that stands in for the gh process; `ghArgs`: arguments put before every command; `now`: test clock. */
  constructor(opts: { ghBinary?: string; ghArgs?: string[]; timeoutMs?: number; run?: (args: string[], cwd?: string) => Promise<GhRun>; now?: () => number } = {}) {
    this.bin = opts.ghBinary;
    this.prefix = opts.ghArgs ?? [];
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.runner = opts.run;
    this.now = opts.now ?? Date.now;
  }

  private run(args: string[], cwd?: string): Promise<Run> {
    if (this.runner) return this.runner(args, cwd);
    return new Promise((resolve) => {
      execFile(
        this.bin ?? resolveTool('gh'),
        [...this.prefix, ...args],
        {
          cwd,
          timeout: this.timeoutMs,
          windowsHide: true,
          maxBuffer: 16 * 1024 * 1024,
          env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' },
        },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : null) : 0;
          resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code });
        },
      );
    });
  }

  /**
   * True when `gh` is installed and signed in. Yes is cached for the run; no only for
   * GH_UNAVAILABLE_TTL_MS, because the user signs in from a terminal and nothing tells oIDE.
   */
  available(): Promise<boolean> {
    const hit = this.availableCache;
    if (hit && (hit.until === undefined || this.now() < hit.until)) return hit.ok;
    const entry: { ok: Promise<boolean>; until?: number } = {
      ok: this.askAvailable().then((ok) => {
        if (!ok) entry.until = this.now() + GH_UNAVAILABLE_TTL_MS;
        return ok;
      }),
    };
    this.availableCache = entry;
    return entry.ok;
  }

  private async askAvailable(): Promise<boolean> {
    const v = await this.run(['--version']);
    if (v.code !== 0) return false;
    const auth = await this.run(['auth', 'status']);
    return auth.code === 0;
  }

  /**
   * Forget a cached no, so the next `available()` asks gh. A yes is kept: `gh auth status` also fails
   * when GitHub cannot be reached, and that must not turn a signed-in gh into a signed-out one.
   */
  refresh(): void {
    if (this.availableCache?.until !== undefined) this.availableCache = undefined;
  }

  /**
   * The signed-in user's repositories (most recently pushed first), with the clone URL their gh
   * `git_protocol` asks for (https by default, ssh when set). Undefined when gh is unavailable.
   */
  async listRepos(limit = 200): Promise<GhRepo[] | undefined> {
    if (!(await this.available())) return undefined;
    const r = await this.run(['repo', 'list', '--limit', String(Math.max(1, Math.min(1000, limit))), '--json', 'nameWithOwner,description,isPrivate,url,sshUrl,pushedAt']);
    if (r.code !== 0) throw new Error(`gh repo list failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    const proto = await this.run(['config', 'get', 'git_protocol']);
    return parseRepoList(r.stdout, proto.code === 0 && proto.stdout.trim() === 'ssh' ? 'ssh' : 'https');
  }

  /** PR for a branch, or undefined when there is none or gh is unavailable. */
  async prView(cwd: string, branch: string): Promise<PrInfo | undefined> {
    return (await this.prLookup(cwd, branch)).pr;
  }

  /** PR for a branch, telling "none" apart from a failure (for backoff). */
  async prLookup(cwd: string, branch: string): Promise<PrLookup> {
    if (!(await this.available())) return { unavailable: true };
    const basics = () => (this.noHead ? PR_FIELDS : `${PR_FIELDS},${HEAD_FIELD}`);
    const fields = () => (this.noRollup ? basics() : this.noAutoMerge ? `${PR_FIELDS},${EXTRA_FIELDS}` : `${PR_FIELDS},${EXTRA_FIELDS},${AUTO_MERGE_FIELD}`);
    let r = await this.run(['pr', 'view', branch, '--json', fields()], cwd);
    if (r.code !== 0 && !this.noRollup && !this.noAutoMerge && UNKNOWN_FIELD.test(r.stderr || r.stdout)) {
      // A gh too old for `autoMergeRequest`: ask without it from now on (auto-merge stays unknown, never asked for).
      this.noAutoMerge = true;
      r = await this.run(['pr', 'view', branch, '--json', fields()], cwd);
    }
    if (r.code !== 0 && !this.noRollup && UNKNOWN_FIELD.test(r.stderr || r.stdout)) {
      // A gh too old for these fields: ask without them from now on (no CI indicator, no auto-fix).
      this.noRollup = true;
      r = await this.run(['pr', 'view', branch, '--json', basics()], cwd);
    }
    if (r.code !== 0 && this.noRollup && !this.noHead && UNKNOWN_FIELD.test(r.stderr || r.stdout)) {
      // Not even the head commit: finished PRs found by branch name are then never trusted.
      this.noHead = true;
      r = await this.run(['pr', 'view', branch, '--json', PR_FIELDS], cwd);
    }
    if (r.code === 0) {
      const pr = parsePrView(r.stdout, { autoMerge: !this.noRollup && !this.noAutoMerge });
      return pr ? { pr } : { error: 'gh pr view returned no state' };
    }
    const msg = (r.stderr || r.stdout).trim();
    if (NO_PR.test(msg)) return {};
    return { error: msg.slice(0, 300) || `gh exited with ${r.code}` };
  }

  /**
   * Pull requests of the repository of `cwd` in one state (`gh pr list --state <state>`), newest
   * first, at most `limit` (1 to 1000): their head branch and head commit. `unavailable` when gh is
   * missing or signed out; `error` with gh's message.
   */
  async prList(cwd: string, opts: { state: 'open' | 'merged'; limit?: number }): Promise<{ prs?: PrListItem[]; error?: string; unavailable?: boolean }> {
    if (!(await this.available())) return { unavailable: true };
    const limit = String(Math.max(1, Math.min(1000, Math.floor(opts.limit ?? 300))));
    const r = await this.run(['pr', 'list', '--state', opts.state, '--limit', limit, '--json', 'number,state,url,isDraft,headRefName,headRefOid'], cwd);
    if (r.code !== 0) return { error: (r.stderr || r.stdout).trim().slice(0, 300) || `gh exited with ${r.code}` };
    const prs = parsePrList(r.stdout);
    return prs ? { prs } : { error: 'gh pr list returned an unexpected shape' };
  }

  /**
   * Issues of the repository of `cwd` that carry `label` (`gh issue list --state <state> --label <label>`),
   * newest first, at most `limit` (1 to ISSUE_LIST_MAX). Issues gh returns in a shape oIDE does not
   * know are left out. `unavailable` when gh is missing or signed out; `error` with gh's message.
   */
  async issueList(cwd: string, opts: { label: string; limit?: number; state?: 'open' | 'closed' }): Promise<IssueListResult> {
    if (!(await this.available())) return { unavailable: true };
    const limit = Math.max(1, Math.min(ISSUE_LIST_MAX, Math.floor(opts.limit ?? ISSUE_LIST_MAX)));
    const closed = opts.state === 'closed';
    // `--label=<label>`: a label that starts with "-" is never read as a flag. Closed issues: the most recently
    // updated first (closing one updates it, so an old issue closed today is in the list), and no bodies.
    const args = ['issue', 'list', '--state', closed ? 'closed' : 'open', `--label=${opts.label}`, '--json', closed ? CLOSED_FIELDS : ISSUE_FIELDS, '--limit', String(limit)];
    if (closed) args.push('--search', 'sort:updated-desc');
    const r = await this.run(args, cwd);
    if (r.code !== 0) return { error: (r.stderr || r.stdout).trim().slice(0, 300) || `gh exited with ${r.code}` };
    const issues = parseIssueList(r.stdout);
    return issues ? { issues } : { error: 'gh issue list returned something oIDE could not read' };
  }

  /**
   * The latest workflow runs on `branch` of the repository of `cwd` (`gh run list --branch <b> --limit <n>
   * --json …`), newest first. Rows gh returns in a shape oIDE does not know are left out. `unavailable` when
   * gh is missing or signed out; `error` with gh's message.
   */
  async runList(cwd: string, branch: string, limit = RUN_LIST_LIMIT): Promise<RunListResult> {
    if (!isBranchName(branch)) return { error: 'not a branch name' };
    if (!(await this.available())) return { unavailable: true };
    const n = Math.max(1, Math.min(100, Math.floor(limit)));
    const r = await this.run(['run', 'list', `--branch=${branch}`, '--limit', String(n), '--json', RUN_FIELDS], cwd);
    if (r.code !== 0) return { error: (r.stderr || r.stdout).trim().slice(0, 300) || `gh exited with ${r.code}` };
    const runs = parseRunList(r.stdout);
    return runs ? { runs } : { error: 'gh run list returned something oIDE could not read' };
  }

  /** The jobs of one workflow run that failed (`gh run view <id> --json jobs`), at most MAX_FAILING. */
  async runFailedJobs(cwd: string, runId: number): Promise<{ jobs?: Array<{ name: string; url?: string }>; error?: string; unavailable?: boolean }> {
    if (!Number.isSafeInteger(runId) || runId <= 0) return { error: 'not a run id' };
    if (!(await this.available())) return { unavailable: true };
    const r = await this.run(['run', 'view', String(runId), '--json', 'jobs'], cwd);
    if (r.code !== 0) return { error: (r.stderr || r.stdout).trim().slice(0, 300) || `gh exited with ${r.code}` };
    const jobs = parseFailedJobs(r.stdout);
    return jobs ? { jobs } : { error: 'gh run view returned something oIDE could not read' };
  }

  /**
   * The log of a workflow run's failed steps (`gh run view <id> --log-failed`), cut to its first `max` bytes
   * (`cleanLog`). Undefined when gh is unavailable, fails, or prints nothing.
   */
  async runFailedLog(cwd: string, runId: number, max = RUN_LOG_MAX): Promise<string | undefined> {
    if (!Number.isSafeInteger(runId) || runId <= 0) return undefined;
    if (!(await this.available())) return undefined;
    const r = await this.run(['run', 'view', String(runId), '--log-failed'], cwd);
    if (r.code !== 0) return undefined;
    return cleanLog(r.stdout, max) || undefined;
  }

  /** One issue by its URL (Refresh from issue); `cwd` is where gh runs. */
  async issueView(cwd: string, url: string): Promise<{ issue?: GhIssue; error?: string; unavailable?: boolean }> {
    if (!parseIssueUrl(url)) return { error: 'Not a GitHub issue link' };
    if (!(await this.available())) return { unavailable: true };
    const r = await this.run(['issue', 'view', url, '--json', `${ISSUE_FIELDS},state`], cwd);
    if (r.code !== 0) return { error: (r.stderr || r.stdout).trim().slice(0, 300) || `gh exited with ${r.code}` };
    const issue = parseIssueList(`[${r.stdout}]`)?.[0];
    return issue ? { issue } : { error: 'gh issue view returned something oIDE could not read' };
  }

  /**
   * The repository gh works with in `cwd` (the one `gh pr create` opens pull requests in): host, owner
   * and name. Undefined when gh is unavailable or cannot tell.
   */
  async repoView(cwd: string): Promise<GhRepoRef | undefined> {
    if (!(await this.available())) return undefined;
    const r = await this.run(['repo', 'view', '--json', 'url'], cwd);
    if (r.code !== 0) return undefined;
    try {
      const url = (JSON.parse(r.stdout) as { url?: unknown }).url;
      return typeof url === 'string' ? parseRepoUrl(url) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Create a PR. Returns its URL, or undefined when gh is unavailable. Throws with gh's message on failure. */
  async prCreate(cwd: string, opts: { title: string; body: string; base?: string; head?: string; draft?: boolean }): Promise<{ url: string } | undefined> {
    if (!(await this.available())) return undefined;
    const args = ['pr', 'create', '--title', opts.title, '--body', opts.body];
    if (opts.base) args.push('--base', opts.base);
    if (opts.head) args.push('--head', opts.head);
    if (opts.draft) args.push('--draft');
    const r = await this.run(args, cwd);
    if (r.code !== 0) throw new Error(`gh pr create failed: ${(r.stderr || r.stdout).trim()}`);
    const url = r.stdout.trim().split(/\r?\n/).reverse().find((l) => /^https?:\/\//.test(l.trim()));
    return { url: (url ?? r.stdout).trim() };
  }

  /**
   * Ask the forge to merge the PR once its own rules are met: `gh pr merge <n> --auto --<method>
   * --match-head-commit <headSha>`. Never without `--auto`; pinned to the head the caller checked, so
   * GitHub refuses when the branch moved in between. On a base branch that requires nothing GitHub
   * merges at once, so callers check `branchRules` first. False when gh is unavailable; throws with
   * gh's message on failure.
   */
  async prMerge(cwd: string, number: number, opts: { method: MergeMethod; headSha: string }): Promise<boolean> {
    if (!Number.isInteger(number) || number <= 0) throw new Error('gh pr merge: not a pull request number');
    if (!MERGE_METHODS.includes(opts.method)) throw new Error('gh pr merge: unknown merge method');
    if (!/^[0-9a-f]{40,64}$/i.test(opts.headSha)) throw new Error('gh pr merge: not a head commit');
    if (!(await this.available())) return false;
    const r = await this.run(['pr', 'merge', String(number), '--auto', `--${opts.method}`, '--match-head-commit', opts.headSha], cwd);
    if (r.code !== 0) throw new Error(`gh pr merge failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`);
    return true;
  }

  /** Comment on a pull request (`gh pr comment <n> --body <text>`). False when gh is unavailable; throws with gh's message. */
  async prComment(cwd: string, number: number, body: string): Promise<boolean> {
    if (!Number.isInteger(number) || number <= 0) throw new Error('gh pr comment: not a pull request number');
    if (!body.trim()) throw new Error('gh pr comment: empty comment');
    if (!(await this.available())) return false;
    const r = await this.run(['pr', 'comment', String(number), '--body', body.slice(0, 4000)], cwd);
    if (r.code !== 0) throw new Error(`gh pr comment failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`);
    return true;
  }

  /** Every job of one workflow run (`gh run view <id> --json jobs`), with its conclusion and how many steps it has. */
  async runJobs(cwd: string, runId: number): Promise<{ jobs?: RunJob[]; error?: string; unavailable?: boolean }> {
    if (!Number.isSafeInteger(runId) || runId <= 0) return { error: 'not a run id' };
    if (!(await this.available())) return { unavailable: true };
    const r = await this.run(['run', 'view', String(runId), '--json', 'jobs'], cwd);
    if (r.code !== 0) return { error: (r.stderr || r.stdout).trim().slice(0, 300) || `gh exited with ${r.code}` };
    const jobs = parseRunJobs(r.stdout);
    return jobs ? { jobs } : { error: 'gh run view returned something oIDE could not read' };
  }

  /**
   * The PR's failed checks that produced no result about the code (`sortCiFailures`): the GitHub Actions
   * runs behind them are read with `runJobs`, at most CI_SORT_MAX_RUNS of them. A run gh cannot read
   * leaves its checks as code failures (the builder is woken, as before).
   */
  async ciNotRun(cwd: string, checks: Pick<PrChecks, 'failed' | 'failing'>): Promise<CiNotRun[]> {
    const runs = new Map<number, RunJob[] | undefined>();
    for (const f of checks.failing ?? []) {
      const ids = actionsJobIds(f.url);
      if (!ids || runs.has(ids.run) || runs.size >= CI_SORT_MAX_RUNS) continue;
      runs.set(ids.run, (await this.runJobs(cwd, ids.run).catch(() => ({ jobs: undefined }))).jobs);
    }
    return sortCiFailures(checks, runs);
  }

  /**
   * Turn GitHub's auto-merge off for the PR: `gh pr merge <n|url> --disable-auto`. With the PR's URL gh
   * needs no repository, so `cwd` can be a neutral folder (an untrusted checkout is never touched).
   * False when gh is unavailable.
   */
  async prAutoMergeOff(cwd: string, pr: number | string): Promise<boolean> {
    if (typeof pr === 'number' ? !Number.isInteger(pr) || pr <= 0 : !/^https:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/\d+$/.test(pr)) throw new Error('gh pr merge: not a pull request number');
    if (!(await this.available())) return false;
    const r = await this.run(['pr', 'merge', String(pr), '--disable-auto'], cwd);
    if (r.code !== 0) throw new Error(`gh pr merge --disable-auto failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`);
    return true;
  }

  /**
   * What the base branch requires before a merge: classic branch protection
   * (`repos/{owner}/{repo}/branches/<b>/protection`, which needs admin rights to read) and the rulesets
   * that apply to it (`repos/{owner}/{repo}/rules/branches/<b>`, readable with read access). `protected`
   * as soon as either source shows a required status check or a required approving review;
   * `unprotected` only when both were read and show none; `unknown` otherwise (fail closed).
   */
  async branchRules(cwd: string, branch: string): Promise<BranchRules> {
    const unknown = (error: string): BranchRules => ({ state: 'unknown', requiredChecks: 0, requiredReviews: 0, error: error.slice(0, 300) });
    if (!isBranchName(branch)) return unknown('not a branch name');
    if (!(await this.available())) return unknown('gh is not installed or not signed in');
    const enc = branch.split('/').map(encodeURIComponent).join('/');
    const accept = ['-H', 'Accept: application/vnd.github+json'];
    let checks = 0;
    let reviews = 0;
    let classicRead = false;
    let classicError = '';
    const p = await this.run(['api', ...accept, `repos/{owner}/{repo}/branches/${enc}/protection`], cwd);
    if (p.code === 0) {
      const c = parseProtection(p.stdout);
      if (c) {
        classicRead = true;
        checks += c.checks;
        reviews = Math.max(reviews, c.reviews);
      } else classicError = 'gh returned branch protection oIDE could not read';
    } else if (NOT_PROTECTED.test(p.stderr || p.stdout)) classicRead = true;
    else {
      classicError = (p.stderr || p.stdout).trim() || `gh exited with ${p.code}`;
      // Without admin rights: the branch itself (read access) says whether it is protected and which
      // status checks it requires, though not its review rules.
      const b = await this.run(['api', ...accept, `repos/{owner}/{repo}/branches/${enc}`], cwd);
      const c = b.code === 0 ? parseBranchSummary(b.stdout) : undefined;
      if (c && !c.protected) {
        classicRead = true;
        classicError = '';
      } else if (c && c.checks > 0) {
        checks += c.checks;
        classicError = '';
      }
    }
    let rulesRead = false;
    let rulesError = '';
    const r = await this.run(['api', ...accept, `repos/{owner}/{repo}/rules/branches/${enc}?per_page=100`], cwd);
    if (r.code === 0) {
      const c = parseBranchRulesets(r.stdout);
      if (c) {
        rulesRead = true;
        checks += c.checks;
        reviews = Math.max(reviews, c.reviews);
      } else rulesError = 'gh returned rulesets oIDE could not read';
    } else rulesError = (r.stderr || r.stdout).trim() || `gh exited with ${r.code}`;
    if (checks > 0 || reviews > 0) return { state: 'protected', requiredChecks: checks, requiredReviews: reviews };
    if (classicRead && rulesRead) return { state: 'unprotected', requiredChecks: 0, requiredReviews: 0 };
    return unknown(classicError || rulesError || 'the branch rules could not be read');
  }
}

/** At most this many issues per `gh issue list`. */
export const ISSUE_LIST_MAX = 100;
const ISSUE_FIELDS = 'number,title,body,url,author,updatedAt';
/** A closed issue only needs to be recognised (its comment says it was closed). */
const CLOSED_FIELDS = 'number,title,url,updatedAt';

/** An issue as `gh issue list --json number,title,body,url,author,updatedAt` gives it. */
export interface GhIssue {
  number: number;
  title: string;
  body: string;
  url: string;
  /** The author's login (absent for a deleted account, "ghost"). */
  author?: string;
  updatedAt: string;
  /** `open` or `closed` (`gh issue view` only). */
  state?: 'open' | 'closed';
}

export interface IssueListResult {
  issues?: GhIssue[];
  error?: string;
  /** gh is missing or signed out. */
  unavailable?: boolean;
}

/** A GitHub repository: `host` lower-cased (github.com, or a GitHub Enterprise host). */
export interface GhRepoRef {
  host: string;
  owner: string;
  repo: string;
}

const GhIssueRow = z.object({
  number: z.number().int().positive(),
  title: z.string().max(10_000),
  body: z.string().max(1_000_000).nullish(),
  url: z.string().max(2000).refine((u) => parseIssueUrl(u) !== undefined),
  author: z.object({ login: z.string().max(100).nullish() }).nullish(),
  updatedAt: z.string().max(64),
  state: z.string().max(20).optional(),
});

/** `gh issue list --json …` → issues; rows that do not fit are skipped. Undefined when it is not a JSON list. */
export function parseIssueList(json: string): GhIssue[] | undefined {
  let rows: unknown;
  try {
    rows = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(rows)) return undefined;
  const out: GhIssue[] = [];
  for (const raw of rows) {
    const r = GhIssueRow.safeParse(raw);
    if (!r.success) continue;
    const v = r.data;
    // A login is letters, digits and dashes (apps: `app/<name>`, bots: `<name>[bot]`); anything else is left out.
    const login = v.author?.login && /^(?:app\/)?[A-Za-z0-9][A-Za-z0-9-]{0,99}(?:\[bot\])?$/.test(v.author.login) ? v.author.login : undefined;
    const state = v.state?.toUpperCase() === 'OPEN' ? 'open' : v.state?.toUpperCase() === 'CLOSED' ? 'closed' : undefined;
    out.push({ number: v.number, title: v.title, body: v.body ?? '', url: v.url, ...(login ? { author: login } : {}), updatedAt: v.updatedAt, ...(state ? { state } : {}) });
  }
  return out;
}

/** How many runs one `gh run list` asks for by default (enough to find every workflow's latest run). */
export const RUN_LIST_LIMIT = 30;
const RUN_FIELDS = 'databaseId,workflowName,status,conclusion,url,headSha,event,createdAt';

/** A workflow run as `gh run list --json databaseId,workflowName,status,conclusion,url,headSha,event,createdAt` gives it. */
export interface GhWorkflowRun {
  id: number;
  workflow: string;
  /** `queued`, `in_progress`, `completed`, … (lower-cased). */
  status: string;
  /** Once completed: `success`, `failure`, `cancelled`, `skipped`, `timed_out`, … (lower-cased); else empty. */
  conclusion: string;
  url?: string;
  headSha: string;
  event: string;
  createdAt: string;
}

export interface RunListResult {
  runs?: GhWorkflowRun[];
  error?: string;
  /** gh is missing or signed out. */
  unavailable?: boolean;
}

/** One line of text from gh: control characters become spaces, trimmed and cut. */
function oneLine(s: string, max: number): string {
  return [...s]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const GhRunRow = z.object({
  databaseId: z.number().int().positive(),
  workflowName: z.string().max(10_000),
  status: z.string().max(40),
  conclusion: z.string().max(40).nullish(),
  url: z.string().max(2000).nullish(),
  headSha: z.string().regex(/^[0-9a-fA-F]{7,64}$/),
  event: z.string().max(60).nullish(),
  createdAt: z.string().max(64).nullish(),
});

/** `gh run list --json …` → runs; rows that do not fit are skipped. Undefined when it is not a JSON list. */
export function parseRunList(json: string): GhWorkflowRun[] | undefined {
  let rows: unknown;
  try {
    rows = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(rows)) return undefined;
  const out: GhWorkflowRun[] = [];
  for (const raw of rows) {
    const r = GhRunRow.safeParse(raw);
    if (!r.success) continue;
    const v = r.data;
    const workflow = oneLine(v.workflowName, 200);
    if (!workflow) continue;
    out.push({
      id: v.databaseId,
      workflow,
      status: v.status.toLowerCase(),
      conclusion: (v.conclusion ?? '').toLowerCase(),
      ...(v.url && /^https:\/\/\S{1,1990}$/.test(v.url) ? { url: v.url } : {}),
      headSha: v.headSha.toLowerCase(),
      event: (v.event ?? '').toLowerCase(),
      createdAt: v.createdAt ?? '',
    });
  }
  return out;
}

/** How much of a failed run's log `runFailedLog` keeps by default (the first 4 KB). */
export const RUN_LOG_MAX = 4096;

/**
 * A CI log as text to quote: colour codes and other control characters (but line breaks and tabs) removed,
 * CRLF made LF, trimmed, then cut to its first `max` bytes of UTF-8 (never in the middle of a character).
 */
export function cleanLog(text: string, max = RUN_LOG_MAX): string {
  const plain = [
    ...text
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''),
  ]
    .map((ch) => {
      const c = ch.charCodeAt(0);
      return ch === '\n' || ch === '\t' || (c >= 32 && c !== 127) ? ch : '';
    })
    .join('')
    .trim();
  const bytes = Buffer.from(plain, 'utf8');
  if (bytes.length <= max) return plain;
  // Cut at a byte limit, then drop a partial character at the end.
  return bytes.subarray(0, max).toString('utf8').replace(/�+$/, '');
}

/** `gh run view <id> --json jobs` → the jobs that failed (name and page), at most MAX_FAILING. Undefined when unreadable. */
export function parseFailedJobs(json: string): Array<{ name: string; url?: string }> | undefined {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return undefined;
  }
  const jobs = v && typeof v === 'object' ? (v as { jobs?: unknown }).jobs : undefined;
  if (!Array.isArray(jobs)) return undefined;
  const out: Array<{ name: string; url?: string }> = [];
  for (const raw of jobs) {
    if (out.length >= MAX_FAILING) break;
    if (!raw || typeof raw !== 'object') continue;
    const j = raw as { name?: unknown; conclusion?: unknown; url?: unknown };
    const conclusion = typeof j.conclusion === 'string' ? j.conclusion.toUpperCase() : '';
    if (!FAILED.has(conclusion) || conclusion === 'CANCELLED') continue;
    const name = typeof j.name === 'string' ? oneLine(j.name, 200) : '';
    if (!name) continue;
    out.push({ name, ...(typeof j.url === 'string' && /^https:\/\/\S{1,1990}$/.test(j.url) ? { url: j.url } : {}) });
  }
  return out;
}

/** One job of a workflow run (`gh run view --json jobs`). `conclusion` lower-cased (empty while it runs). */
export interface RunJob {
  id?: number;
  name: string;
  conclusion: string;
  /** How many steps the job has: none means no runner ever picked it up. */
  steps: number;
}

/**
 * Why a failed check produced no result about the code: `no-runner` (the job never started on a runner:
 * "not acquired by Runner", no steps ran) or `knock-on` (cancelled because another job failed, e.g. a
 * matrix's fail-fast).
 */
export type CiNotRunReason = 'no-runner' | 'knock-on';
export interface CiNotRun {
  /** The failed check's name, as in `PrChecks.failing`. */
  name: string;
  reason: CiNotRunReason;
}

/** How many workflow runs one PR lookup reads to sort its failed checks. */
export const CI_SORT_MAX_RUNS = 5;

/** `gh run view <id> --json jobs` → every job, or undefined when unreadable. */
export function parseRunJobs(json: string): RunJob[] | undefined {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return undefined;
  }
  const jobs = v && typeof v === 'object' ? (v as { jobs?: unknown }).jobs : undefined;
  if (!Array.isArray(jobs)) return undefined;
  const out: RunJob[] = [];
  for (const raw of jobs.slice(0, 1000)) {
    if (!raw || typeof raw !== 'object') continue;
    const j = raw as { databaseId?: unknown; name?: unknown; conclusion?: unknown; url?: unknown; steps?: unknown };
    const name = typeof j.name === 'string' ? oneLine(j.name, 200) : '';
    // The job id: `databaseId`, else the end of its page (`…/actions/runs/<run>/job/<id>`).
    const id = typeof j.databaseId === 'number' && Number.isSafeInteger(j.databaseId) ? j.databaseId : actionsJobIds(typeof j.url === 'string' ? j.url : undefined)?.job;
    out.push({
      ...(id ? { id } : {}),
      name,
      conclusion: typeof j.conclusion === 'string' ? j.conclusion.toLowerCase() : '',
      steps: Array.isArray(j.steps) ? j.steps.length : 0,
    });
  }
  return out;
}

/** A GitHub Actions job page (`https://<host>/<o>/<r>/actions/runs/<run>/job/<job>`) → its run and job ids. */
export function actionsJobIds(url: string | undefined): { run: number; job: number } | undefined {
  const m = url ? /^https:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/actions\/runs\/(\d{1,15})\/job\/(\d{1,15})(?:[/?#]|$)/.exec(url) : null;
  if (!m) return undefined;
  const run = Number(m[1]);
  const job = Number(m[2]);
  return run > 0 && job > 0 ? { run, job } : undefined;
}

/**
 * Sort a PR's failed checks before anyone is woken. Infrastructure (no result about the code): a job
 * cancelled while another check failed (`knock-on`), or a job with no steps (`no-runner`: never picked
 * up by a runner). Everything else is a code failure and is not returned: commit statuses, checks that
 * are not GitHub Actions jobs, jobs whose run could not be read (`runs` has no jobs for it), a job that
 * ran and failed or timed out, and a job cancelled on its own (a timeout, a person).
 * `runs`: the jobs of each run behind the failed checks, by run id.
 */
export function sortCiFailures(checks: Pick<PrChecks, 'failed' | 'failing'>, runs: ReadonlyMap<number, readonly RunJob[] | undefined>): CiNotRun[] {
  const failing = checks.failing ?? [];
  const job = (url: string | undefined): RunJob | undefined => {
    const ids = actionsJobIds(url);
    return ids ? runs.get(ids.run)?.find((j) => j.id === ids.job) : undefined;
  };
  const found = failing.map((f) => ({ f, j: job(f.url) }));
  // Failed checks that were not cancelled, named or only counted (beyond MAX_FAILING): any of them makes a cancel a knock-on.
  const cancelled = found.filter((x) => x.j?.conclusion === 'cancelled').length;
  const otherFailed = checks.failed - cancelled > 0;
  const out: CiNotRun[] = [];
  for (const { f, j } of found) {
    if (!j) continue;
    if (j.conclusion === 'cancelled' && otherFailed) out.push({ name: f.name, reason: 'knock-on' });
    else if (j.steps === 0 && j.conclusion !== 'success') out.push({ name: f.name, reason: 'no-runner' });
  }
  return out;
}

/** `https://<host>/<owner>/<repo>` (a trailing `.git` or slash is fine) → its parts, or undefined. */
export function parseRepoUrl(url: string): GhRepoRef | undefined {
  const m = /^https:\/\/([A-Za-z0-9.-]+(?::\d{1,5})?)\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? { host: m[1]!.toLowerCase(), owner: m[2]!, repo: m[3]! } : undefined;
}

/** A plain branch name to put in a gh api path (no spaces, control characters, `..`, or a leading dash). */
function isBranchName(b: string): boolean {
  if (!b || b.length > 255 || b.startsWith('-') || b.startsWith('/') || b.includes('..')) return false;
  for (const ch of b) {
    const c = ch.charCodeAt(0);
    if (c <= 32 || c === 127 || '~^:?*[\\'.includes(ch)) return false;
  }
  return true;
}

/** `gh api …/branches/<b>/protection` → required checks and approving reviews, or undefined when unreadable. */
export function parseProtection(json: string): { checks: number; reviews: number } | undefined {
  try {
    const v = JSON.parse(json) as { required_status_checks?: { contexts?: unknown; checks?: unknown } | null; required_pull_request_reviews?: { required_approving_review_count?: unknown } | null } | null;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const names = new Set<string>();
    const rsc = v.required_status_checks;
    if (rsc && Array.isArray(rsc.contexts)) for (const c of rsc.contexts) if (typeof c === 'string' && c) names.add(c);
    if (rsc && Array.isArray(rsc.checks)) for (const c of rsc.checks as Array<{ context?: unknown } | null>) if (c && typeof c.context === 'string' && c.context) names.add(c.context);
    return { checks: names.size, reviews: reviewCount(v.required_pull_request_reviews?.required_approving_review_count) };
  } catch {
    return undefined;
  }
}

/**
 * `gh api …/branches/<b>` (read access) → whether the branch is protected and how many status checks
 * its classic protection requires (`protection.required_status_checks`), or undefined when unreadable.
 */
export function parseBranchSummary(json: string): { protected: boolean; checks: number } | undefined {
  try {
    const v = JSON.parse(json) as { protected?: unknown; protection?: { required_status_checks?: { contexts?: unknown; checks?: unknown } | null } | null } | null;
    if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.protected !== 'boolean') return undefined;
    const names = new Set<string>();
    const rsc = v.protection?.required_status_checks;
    if (rsc && Array.isArray(rsc.contexts)) for (const c of rsc.contexts) if (typeof c === 'string' && c) names.add(c);
    if (rsc && Array.isArray(rsc.checks)) for (const c of rsc.checks as Array<{ context?: unknown } | null>) if (c && typeof c.context === 'string' && c.context) names.add(c.context);
    return { protected: v.protected, checks: names.size };
  } catch {
    return undefined;
  }
}

/**
 * `gh api …/rules/branches/<b>` (a list of rules; a list of such pages is accepted too) → the required
 * status checks and approving reviews of the rulesets in force, or undefined when unreadable.
 */
export function parseBranchRulesets(json: string): { checks: number; reviews: number } | undefined {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(v)) return undefined;
  const rules: unknown[] = v.every((x) => Array.isArray(x)) ? (v as unknown[][]).flat() : v;
  const names = new Set<string>();
  let reviews = 0;
  for (const raw of rules) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as { type?: unknown; parameters?: { required_status_checks?: unknown; required_approving_review_count?: unknown } | null };
    if (r.type === 'required_status_checks' && Array.isArray(r.parameters?.required_status_checks)) {
      for (const c of r.parameters.required_status_checks as Array<{ context?: unknown } | null>) if (c && typeof c.context === 'string' && c.context) names.add(c.context);
    } else if (r.type === 'pull_request') reviews = Math.max(reviews, reviewCount(r.parameters?.required_approving_review_count));
  }
  return { checks: names.size, reviews };
}

function reviewCount(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.min(100, Math.floor(n)) : 0;
}

/** `autoMergeRequest` from `gh pr view --json` (null when off) → on/off with the method GitHub will use. */
export function parseAutoMerge(v: unknown): { on: boolean; method?: MergeMethod } {
  if (!v || typeof v !== 'object') return { on: false };
  const m = (v as { mergeMethod?: unknown }).mergeMethod;
  const method = typeof m === 'string' ? (m.toLowerCase() as MergeMethod) : undefined;
  return { on: true, ...(method && MERGE_METHODS.includes(method) ? { method } : {}) };
}

/** `opts.autoMerge`: `autoMergeRequest` was asked for, so its absence means off (else auto-merge stays unknown). */
export function parsePrView(json: string, opts: { autoMerge?: boolean } = {}): PrInfo | undefined {
  try {
    const v = JSON.parse(json) as {
      state?: string;
      number?: number;
      url?: string;
      isDraft?: boolean;
      mergeCommit?: { oid?: string } | null;
      statusCheckRollup?: unknown;
      mergeable?: unknown;
      headRefOid?: unknown;
      baseRefName?: unknown;
      autoMergeRequest?: unknown;
    };
    if (!v.state) return undefined;
    const state = v.isDraft && v.state === 'OPEN' ? 'draft' : v.state.toLowerCase();
    const checks = summarizeChecks(v.statusCheckRollup);
    const m = typeof v.mergeable === 'string' ? v.mergeable.toLowerCase() : '';
    const mergeable = m === 'mergeable' || m === 'conflicting' || m === 'unknown' ? m : undefined;
    const headSha = typeof v.headRefOid === 'string' && /^[0-9a-f]{7,64}$/i.test(v.headRefOid) ? v.headRefOid.toLowerCase() : undefined;
    const baseBranch = typeof v.baseRefName === 'string' && v.baseRefName.length > 0 && v.baseRefName.length <= 255 ? v.baseRefName : undefined;
    return {
      state,
      number: v.number,
      url: v.url,
      ...(v.mergeCommit?.oid ? { mergeCommit: v.mergeCommit.oid } : {}),
      ...(checks ? { checks } : {}),
      ...(mergeable ? { mergeable } : {}),
      ...(headSha ? { headSha } : {}),
      ...(baseBranch ? { baseBranch } : {}),
      ...(opts.autoMerge || 'autoMergeRequest' in v ? { autoMerge: parseAutoMerge(v.autoMergeRequest) } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Check run conclusions and commit status states that count as a failed check. */
const FAILED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);

/**
 * `statusCheckRollup` from `gh pr view --json` → counts, or undefined when there are no checks.
 * Items are CheckRuns (`status`, `conclusion`) or StatusContexts (`state`). A check run counts as
 * finished once its status is COMPLETED; a status context once its state is not PENDING/EXPECTED.
 */
export function summarizeChecks(rollup: unknown): PrChecks | undefined {
  if (!Array.isArray(rollup)) return undefined;
  let total = 0;
  let completed = 0;
  let failed = 0;
  const failing: Array<{ name: string; url?: string }> = [];
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  const note = (name: string, url: string) => {
    if (failing.length >= MAX_FAILING) return;
    // Control characters (newlines included) become spaces: a check name stays on one line.
    const n = [...name]
      .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch))
      .join('')
      .trim()
      .slice(0, 200);
    if (!n) return;
    failing.push({ name: n, ...(/^https:\/\/\S{1,1990}$/.test(url) ? { url } : {}) });
  };
  for (const raw of rollup) {
    if (!raw || typeof raw !== 'object') continue;
    const c = raw as { __typename?: unknown; status?: unknown; conclusion?: unknown; state?: unknown; name?: unknown; workflowName?: unknown; context?: unknown; detailsUrl?: unknown; targetUrl?: unknown };
    const up = (x: unknown) => (typeof x === 'string' ? x.toUpperCase() : '');
    if (c.__typename === 'StatusContext' || (c.status === undefined && typeof c.state === 'string')) {
      const st = up(c.state);
      total++;
      if (st === 'PENDING' || st === 'EXPECTED' || !st) continue;
      completed++;
      if (FAILED.has(st)) {
        failed++;
        note(str(c.context), str(c.targetUrl));
      }
    } else {
      total++;
      if (up(c.status) !== 'COMPLETED') continue;
      completed++;
      if (FAILED.has(up(c.conclusion))) {
        failed++;
        const wf = str(c.workflowName);
        const name = str(c.name);
        note(wf && name && wf !== name ? `${wf} / ${name}` : name || wf, str(c.detailsUrl));
      }
    }
  }
  if (!total) return undefined;
  const state = completed < total ? 'pending' : failed ? 'failure' : 'success';
  return { state, total, completed, failed, ...(failing.length ? { failing } : {}) };
}

export interface GhRepo {
  nameWithOwner: string;
  description?: string;
  isPrivate: boolean;
  cloneUrl: string;
  updatedAt?: string;
}

/** `gh repo list --json nameWithOwner,description,isPrivate,url,sshUrl,pushedAt` → repos, newest push first. */
export function parseRepoList(json: string, protocol: 'https' | 'ssh' = 'https'): GhRepo[] {
  let rows: unknown;
  try {
    rows = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const out: GhRepo[] = [];
  for (const v of rows as Array<Record<string, unknown>>) {
    if (!v || typeof v.nameWithOwner !== 'string' || typeof v.url !== 'string') continue;
    const https = `${v.url.replace(/\/+$/, '')}.git`;
    const cloneUrl = protocol === 'ssh' && typeof v.sshUrl === 'string' && v.sshUrl ? v.sshUrl : https;
    out.push({
      nameWithOwner: v.nameWithOwner,
      ...(typeof v.description === 'string' && v.description ? { description: v.description } : {}),
      isPrivate: v.isPrivate === true,
      cloneUrl,
      ...(typeof v.pushedAt === 'string' ? { updatedAt: v.pushedAt } : {}),
    });
  }
  return out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}

/** One row of `gh pr list`. */
export interface PrListItem {
  number: number;
  /** `open`, `draft`, `closed` or `merged`. */
  state: string;
  url?: string;
  headRefName: string;
  headRefOid?: string;
}

const PrListRow = z.object({
  number: z.number().int(),
  state: z.string(),
  url: z.string().optional(),
  isDraft: z.boolean().optional(),
  headRefName: z.string(),
  headRefOid: z.string().optional(),
});

/** `gh pr list --json number,state,url,isDraft,headRefName,headRefOid`; rows in another shape are left out. */
export function parsePrList(json: string): PrListItem[] | undefined {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(v)) return undefined;
  const out: PrListItem[] = [];
  for (const row of v) {
    const r = PrListRow.safeParse(row);
    if (!r.success) continue;
    const state = r.data.isDraft && r.data.state === 'OPEN' ? 'draft' : r.data.state.toLowerCase();
    out.push({ number: r.data.number, state, headRefName: r.data.headRefName, ...(r.data.url ? { url: r.data.url } : {}), ...(r.data.headRefOid ? { headRefOid: r.data.headRefOid } : {}) });
  }
  return out;
}
