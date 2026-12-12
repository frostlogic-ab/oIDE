/**
 * Plan with an agent's Changes since select (designSince.ts): one per design in the context, under the
 * Context row, with what changed since the chosen version (`artifacts.designChanges`) under it.
 */
import { useEffect, useState } from 'react';
import type { ContextChip } from '@oide/protocol';
import { Select } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../../lib/bridge';
import { SINCE_NOTHING, sinceCounts, sinceOptions, type DesignSinceDefault, type SinceDesign } from './designSince';

/**
 * The designs among the context's artifact chips, in the chips' order, with their kept versions and
 * last plan. Each artifact is read once; one that can't be read (or is not a design) is left out.
 */
export function useSinceDesigns(context: readonly ContextChip[]): { designs: SinceDesign[]; loading: boolean } {
  const [read, setRead] = useState<ReadonlyMap<string, SinceDesign | null>>(new Map());
  const ids = context.flatMap((c) => (c.kind === 'artifact' ? [c.id] : []));
  const key = ids.join('\n');
  useEffect(() => {
    const todo = key.split('\n').filter((id) => id && !read.has(id));
    if (!todo.length) return;
    let live = true;
    void Promise.all(
      todo.map(async (id): Promise<[string, SinceDesign | null]> => {
        try {
          const got = await oide.invoke('artifacts.get', { id });
          if (got.meta.kind !== 'design') return [id, null];
          const planned = await invokeOr('artifacts.designPlanned', { id }, null);
          return [id, { id, title: got.meta.title, version: got.meta.version, versions: got.versions, planned }];
        } catch {
          return [id, null];
        }
      }),
    ).then((pairs) => {
      if (live) setRead((m) => new Map([...m, ...pairs]));
    });
    return () => {
      live = false;
    };
    // `read` is only a cache of what is already done: reading again on its change would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return {
    designs: ids.flatMap((id) => {
      const d = read.get(id);
      return d ? [d] : [];
    }),
    loading: ids.some((id) => !read.has(id)),
  };
}

type Counts = { state: 'loading' } | { state: 'ok'; text: string } | { state: 'error'; text: string };

/** What changed in `design` since `from` (to its current version), as the line under the select. */
function useSinceCounts(design: SinceDesign, from: number | null): Counts | null {
  const [counts, setCounts] = useState<Counts | null>(null);
  useEffect(() => {
    if (from === null) return setCounts(null);
    if (from >= design.version) return setCounts({ state: 'ok', text: `No changes since v${from}` });
    let live = true;
    setCounts({ state: 'loading' });
    oide
      .invoke('artifacts.designChanges', { id: design.id, from, to: design.version })
      // A version pruned since the dialog opened: main lists the changes from the oldest kept one instead.
      .then((c) => live && setCounts({ state: 'ok', text: c.notKept !== undefined ? `v${c.notKept} is no longer kept; showing changes from v${c.from}: ${sinceCounts(c)}` : sinceCounts(c) }))
      .catch((err) => live && setCounts({ state: 'error', text: `Can't list what changed: ${ipcErrorMessage(err)}` }));
    return () => {
      live = false;
    };
  }, [design.id, design.version, from]);
  return counts;
}

export interface DesignSinceFieldProps {
  design: SinceDesign;
  def: DesignSinceDefault;
  /** The chosen version; null: the whole design. */
  value: number | null;
  onChange: (version: number | null) => void;
  /** Several designs in the context: the label names this one. */
  named: boolean;
  disabled?: boolean;
}

export function DesignSinceField({ design, def, value, onChange, named, disabled }: DesignSinceFieldProps) {
  const counts = useSinceCounts(design, value);
  const hint =
    value === null
      ? `The planner gets the whole design (v${design.version}).`
      : counts === null || counts.state === 'loading'
        ? 'Counting the changes…'
        : counts.state === 'ok'
          ? counts.text
          : undefined;
  return (
    <Select
      label={named ? `Changes since in ${design.title}` : 'Changes since'}
      value={value === null ? SINCE_NOTHING : String(value)}
      options={sinceOptions(design, def)}
      hint={hint && <span aria-live="polite">{hint}</span>}
      error={counts?.state === 'error' ? counts.text : undefined}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value === SINCE_NOTHING ? null : Number(e.target.value))}
    />
  );
}
