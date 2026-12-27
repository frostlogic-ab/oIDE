import type { AgentPrInfo } from '@oide/protocol';
import { Badge, Button, Icon, StatusDot, cn, type BadgeTone, type MenuItem } from '@oide/ui';
import { ipcErrorMessage, oide } from '../lib/bridge';
import { toast } from '../stores/ui';

/**
 * "View PR #12" plus the PR's state and CI checks, for an agent whose branch has a pull request (tile, Focus,
 * Review). Opens the URL in the system browser through main's external-link allow-list.
 */
export const PR_STATE_LABEL: Record<AgentPrInfo['state'], string> = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };
const PR_STATE_TONE: Record<AgentPrInfo['state'], BadgeTone> = { open: 'ok', draft: 'neutral', merged: 'violet', closed: 'bad' };

export function openPrPage(url: string): void {
  oide.invoke('shell.openExternal', { url }).catch((err: unknown) => toast(`Could not open the pull request page: ${ipcErrorMessage(err)}`, 'error'));
}

/** Landing (ADR 0038): the PR was opened by oIDE on its own once the work was Verified. */
export const OPENED_BY_OIDE = 'Opened by oIDE after verification';

export function PrStateBadge({ pr }: { pr: AgentPrInfo }) {
  return (
    <Badge tone={PR_STATE_TONE[pr.state]} title={`Pull request #${pr.number} is ${pr.state}${pr.openedBy === 'oide' ? `. ${OPENED_BY_OIDE}` : ''}`}>
      {pr.state === 'closed' ? 'PR closed' : PR_STATE_LABEL[pr.state]}
    </Badge>
  );
}

const checksUrl = (pr: AgentPrInfo): string => `${pr.url.replace(/\/+$/, '')}/checks`;

type Checks = NonNullable<AgentPrInfo['checks']>;

const NOT_RUN_WHY: Record<NonNullable<Checks['notRun']>[number]['reason'], string> = { 'no-runner': 'no runner', 'knock-on': 'cancelled because another job failed' };

/** Every failed check produced no result about the code (no runner, cancelled by another job's failure): nobody was woken. */
export function ciDidNotRun(c: Checks): boolean {
  const n = c.notRun?.length ?? 0;
  return c.state === 'failure' && n > 0 && c.failed <= n;
}

/** "CI did not run Unit tests (macos-latest): no runner" for each check that produced no result. */
function notRunText(c: Checks): string {
  return (c.notRun ?? []).map((n) => `CI did not run ${n.name}: ${NOT_RUN_WHY[n.reason]}`).join('; ');
}

/** "7 of 9 checks finished, 1 failed" (tooltip and accessible name of the CI indicator). */
export function checksDescription(c: Checks): string {
  const failed = c.failed ? `, ${c.failed} failed` : '';
  if (c.state === 'pending') return `CI running: ${c.completed} of ${c.total} checks finished${failed}`;
  if (ciDidNotRun(c)) return notRunText(c);
  if (c.state === 'failure') return `CI failed: ${c.failed} of ${c.total} checks failed${c.notRun?.length ? ` (${notRunText(c)})` : ''}`;
  return `CI passed: all ${c.total} checks passed`;
}

/**
 * CI on the PR's head commit: amber pulsing dot and "7/9" while checks run, a green check when
 * they all passed, red when one failed (already while others still run), amber "did not run" when every
 * failed check never ran (no runner) or was cancelled by another job's failure. Opens the PR's Checks tab,
 * where a person reruns the jobs.
 */
export function PrChecks({ pr }: { pr: AgentPrInfo }) {
  const c = pr.checks;
  if (!c || (pr.state !== 'open' && pr.state !== 'draft')) return null;
  const notRun = ciDidNotRun(c);
  const failing = c.failed > 0 && !notRun;
  const tone = failing ? 'text-bad' : c.state === 'pending' || notRun ? 'text-warn' : 'text-ok';
  const label = checksDescription(c);
  return (
    <button
      type="button"
      onClick={() => openPrPage(checksUrl(pr))}
      title={`${label}. Open the checks on GitHub${notRun ? ' to rerun them' : ''}.`}
      aria-label={`${label}. Open the checks of pull request #${pr.number}.`}
      className={cn('inline-flex items-center gap-1 h-5 px-1 rounded-[6px] text-[11px] font-mono whitespace-nowrap border-0 bg-transparent cursor-pointer hover:underline hover:bg-raised', tone)}
    >
      {c.state === 'pending' ? (
        <StatusDot color={failing ? 'var(--color-bad)' : 'var(--color-warn)'} size={7} className="motion-safe:animate-pulse" />
      ) : (
        <Icon name={failing || notRun ? 'alert-circle' : 'check'} size={12} />
      )}
      {notRun ? 'did not run' : c.state === 'failure' ? `${c.failed} failed` : `${c.completed}/${c.total}`}
    </button>
  );
}

/** Just the "View PR #12" button; tiles lay it out apart from the state badge and CI so their footer wraps cleanly. */
export function PrButton({ pr, size = 28 }: { pr: AgentPrInfo; size?: 28 | 32 }) {
  return (
    <Button
      variant="review-outline"
      size={size}
      icon="external-link"
      onClick={() => openPrPage(pr.url)}
      aria-label={`View pull request #${pr.number} (${pr.state})`}
      {...(pr.openedBy === 'oide' ? { title: OPENED_BY_OIDE } : {})}
    >
      View PR #{pr.number}
    </Button>
  );
}

/** Auto-merge through the forge (ADR 0038): what Review says when oIDE asked GitHub to merge the PR. */
export const AUTO_MERGE_BY_OIDE = 'oIDE asked GitHub to merge this when its checks pass';

/** "Auto-merge on": GitHub merges this open PR by itself once its required checks and reviews pass. */
export function AutoMergeBadge({ pr }: { pr: AgentPrInfo }) {
  if (!pr.autoMerge?.on || (pr.state !== 'open' && pr.state !== 'draft')) return null;
  const how = pr.autoMerge.method ? ` (${pr.autoMerge.method})` : '';
  const title = pr.autoMerge.byOide ? `${AUTO_MERGE_BY_OIDE}${how}.` : `GitHub merges pull request #${pr.number} once its required checks and reviews pass${how}.`;
  return (
    <Badge tone="review" title={title}>
      Auto-merge on
    </Badge>
  );
}

/** The PR's state badge, auto-merge and CI checks, kept together (they never wrap apart). */
export function PrStatus({ pr }: { pr: AgentPrInfo }) {
  return (
    <span className="inline-flex items-center gap-1.5 shrink-0">
      <PrStateBadge pr={pr} />
      <AutoMergeBadge pr={pr} />
      <PrChecks pr={pr} />
    </span>
  );
}

/** What `PrLink` shows and opens, as menu items: the pull request with its state, and its checks (Focus on a phone). */
export function prMenuItems(pr: AgentPrInfo): MenuItem[] {
  const live = pr.state === 'open' || pr.state === 'draft';
  const state = `${PR_STATE_LABEL[pr.state]}${live && pr.autoMerge?.on ? ' · auto-merge on' : ''}`;
  const items: MenuItem[] = [{ id: 'pr', label: `View PR #${pr.number}`, icon: 'external-link', hint: state, onSelect: () => openPrPage(pr.url) }];
  if (pr.checks && live) items.push({ id: 'pr-checks', label: checksDescription(pr.checks), icon: 'external-link', onSelect: () => openPrPage(checksUrl(pr)) });
  return items;
}

export function PrLink({ pr, size = 28, className }: { pr: AgentPrInfo; size?: 28 | 32; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 ${className ?? ''}`}>
      <PrButton pr={pr} size={size} />
      <PrStatus pr={pr} />
    </span>
  );
}
