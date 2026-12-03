import type { AgentKeptBoth, AgentSummary } from '@oide/protocol';

const SECTION_LABEL = 'text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

/** "Resolved by oIDE: kept both sides in 2 files". */
export function keptBothLine(k: Pick<AgentKeptBoth, 'files'>): string {
  const n = k.files.length;
  return `Resolved by oIDE: kept both sides in ${n} ${n === 1 ? 'file' : 'files'}`;
}

/**
 * Review: oIDE merged the branch this work lands on into it and resolved its conflicts on its own (ADR 0038
 * amendment 2026-12-02): in every conflicted hunk both sides only added lines, so each kept both, the base
 * branch's lines first. The hunks are listed so a person can see exactly what oIDE decided.
 */
export function KeptBothNote({ agent }: { agent: Pick<AgentSummary, 'keptBoth'> }) {
  const k = agent.keptBoth;
  if (!k || !k.files.length) return null;
  const target = k.target.replace(/^origin\//, '');
  return (
    <section className="flex flex-col gap-1.5" aria-labelledby="kept-both-title" data-testid="kept-both-note">
      <h2 id="kept-both-title" className={`m-0 ${SECTION_LABEL}`}>
        Merge of {target}
      </h2>
      <span className="text-[12.5px] text-ink-2 leading-[1.45]">
        {keptBothLine(k)}. Both {target} and this branch only added lines at the same spot, so oIDE kept {target}'s lines first, then this branch's, and ran the checks
        again.
      </span>
      <ul className="list-none m-0 p-0 flex flex-col gap-1">
        {k.files.map((f, i) => (
          <li key={f.path} className="min-w-0">
            <details className="group rounded-md border border-line bg-card" open={i === 0}>
              <summary className="cursor-pointer px-2 py-1 text-[12px] text-ink-2 flex items-center gap-2 min-w-0">
                <span className="font-mono truncate flex-1 min-w-0" title={f.path}>
                  {f.path}
                </span>
                <span className="text-ink-3 shrink-0">
                  {f.hunks} {f.hunks === 1 ? 'hunk' : 'hunks'}
                </span>
              </summary>
              <div className="px-2 pb-2 flex flex-col gap-2">
                {f.shown.map((h, i) => (
                  <div key={i} className="font-mono text-[11.5px] leading-[1.5] rounded border border-line-6 bg-panel overflow-x-auto">
                    <HunkSide label={`from ${target}`} lines={h.base} more={h.moreBase} />
                    <HunkSide label="from this branch" lines={h.branch} more={h.moreBranch} />
                  </div>
                ))}
                {f.shown.length < f.hunks && <span className="text-[11.5px] text-ink-3">{f.hunks - f.shown.length} more not shown; open the diff to see them.</span>}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

function HunkSide({ label, lines, more }: { label: string; lines: string[]; more?: number | undefined }) {
  return (
    <div className="px-2 py-1">
      <div className="font-sans text-[11px] text-ink-3">{label}</div>
      {lines.map((l, i) => (
        <div key={i} className="whitespace-pre text-ink-2">
          + {l}
        </div>
      ))}
      {more ? <div className="font-sans text-[11px] text-ink-3">and {more} more lines</div> : null}
    </div>
  );
}
