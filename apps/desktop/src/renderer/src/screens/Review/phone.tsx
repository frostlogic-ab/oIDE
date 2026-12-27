import { Icon, IconButton, SegmentedControl, type IconName } from '@oide/ui';

/** What a phone shows of Review, one at a time. */
export type ReviewPart = 'files' | 'diff' | 'summary';

const LABEL = 'inline-flex items-center gap-1.5';

function Count({ icon, n, what }: { icon?: IconName; n: number; what: string }) {
  if (!n) return null;
  return (
    <span className="inline-flex items-center gap-1 text-ink-3">
      {icon && <Icon name={icon} size={12} />}
      <span aria-hidden="true">{n}</span>
      <span className="sr-only">
        {n} {n === 1 ? what : `${what}s`}
      </span>
    </span>
  );
}

/** The switch over Review on a phone: Files with how many changed, Diff, Summary with how many comments there are. */
export function PartSwitch({ part, onPart, files, comments }: { part: ReviewPart; onPart(p: ReviewPart): void; files: number; comments: number }) {
  return (
    <div className="shrink-0 px-2 py-1 border-b border-line bg-panel">
      <SegmentedControl<ReviewPart>
        label="Part of the review"
        className="flex! *:flex-auto *:px-1.5!"
        value={part}
        onChange={onPart}
        options={[
          {
            value: 'files',
            label: (
              <span className={LABEL}>
                Files
                <Count n={files} what="file" />
              </span>
            ),
          },
          { value: 'diff', label: 'Diff' },
          {
            value: 'summary',
            label: (
              <span className={LABEL}>
                Summary
                <Count icon="comment" n={comments} what="comment" />
              </span>
            ),
          },
        ]}
      />
    </div>
  );
}

interface StepBarProps {
  /** Index of the open file, and how many there are. */
  file: number;
  files: number;
  onFile(dir: 1 | -1): void;
  /** Index of the change at the top of the diff, and how many this file has. */
  hunk: number;
  hunks: number;
  /** Not in the split view, which steps through nothing. */
  onHunk?: (dir: 1 | -1) => void;
}

/**
 * Previous and next file, previous and next change under the diff, for who has no J, K, ] and [ keys: a finger or a phone's
 * window. Changes go on into the next file; files go round, as the keys do.
 */
export function StepBar({ file, files, onFile, hunk, hunks, onHunk }: StepBarProps) {
  const at = 'min-w-0 truncate text-[12px] text-ink-3 tabular-nums';
  return (
    <div role="group" aria-label="Go through the changes" className="hidden touch:flex phone:flex shrink-0 items-center justify-between px-1 border-t border-line bg-panel">
      <div className="flex items-center min-w-0">
        <IconButton icon="chevron-left" aria-label="Previous file" disabled={files < 2} onClick={() => onFile(-1)} />
        <span className={at}>
          File {file + 1}/{files}
        </span>
        <IconButton icon="chevron-right" aria-label="Next file" disabled={files < 2} onClick={() => onFile(1)} />
      </div>
      {onHunk && (
        <div className="flex items-center min-w-0">
          <IconButton icon="chevron-up" aria-label="Previous change" disabled={file === 0 && hunk === 0} onClick={() => onHunk(-1)} />
          <span className={at}>{hunks ? `Change ${hunk + 1}/${hunks}` : 'No changes'}</span>
          <IconButton icon="chevron-down" aria-label="Next change" disabled={file >= files - 1 && hunk >= hunks - 1} onClick={() => onHunk(1)} />
        </div>
      )}
    </div>
  );
}
