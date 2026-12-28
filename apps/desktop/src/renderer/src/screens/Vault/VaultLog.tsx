import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { VaultLogProblem } from '@oide/protocol';
import { Button, EmptyState, Icon, SectionLabel, Select, Spinner } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { visibleText } from '../../lib/visibleText';
import { keepPlace } from './keepPlace';
import { byDay, problemTimes, toItems, type LogItem } from './log';
import { LogRow } from './LogRow';
import type { VaultEntries } from './useEntries';
import { useLog, type VaultLogData } from './useLog';

/** The tab Log of an entry. */
export function EntryLog({ entryId, data }: { entryId: string; data: VaultEntries }) {
  const list = useRef<HTMLDivElement>(null);
  const log = useLog({ entryId }, useKeepPlace(list));
  const items = useItems(log);
  return (
    <div ref={list} className="flex flex-col gap-4">
      <Check onlyProblems />
      {items && !log.more && !items.some((i) => i.kind === 'ask') && <EmptyState size="compact" title="No agent has asked for this entry" description="Every request and use will be listed here." />}
      <Rows log={log} items={items} data={data} headings="h3" />
    </div>
  );
}

/** Of one system entry, under its row. */
export function SystemLog({ id, data }: { id: string; data: VaultEntries }) {
  const list = useRef<HTMLDivElement>(null);
  const log = useLog({ entryId: id }, useKeepPlace(list));
  return (
    <div ref={list} className="flex flex-col gap-4">
      <Rows log={log} items={useItems(log)} data={data} headings="h3" />
    </div>
  );
}

/** The tab Log of the Vault: every entry, and what the person did. */
export function WholeLog({ data }: { data: VaultEntries }) {
  const list = useRef<HTMLDivElement>(null);
  const [agentId, setAgent] = useState('');
  const [projectId, setProject] = useState('');
  const log = useLog({ agentId: agentId || undefined, projectId: projectId || undefined }, useKeepPlace(list));
  const items = useItems(log);
  const options = (all: string, names: VaultLogData['agents']) => [{ value: '', label: all }, ...names.map(({ id, name }) => ({ value: id, label: visibleText(name) }))];
  return (
    <>
      <div className="mt-4 grid grid-cols-2 gap-2 max-w-[460px]">
        <Select label="Agent" value={agentId} onChange={(e) => setAgent(e.target.value)} options={options('All agents', log.agents)} className="w-full" />
        <Select label="Project" value={projectId} onChange={(e) => setProject(e.target.value)} options={options('All projects', log.projects)} className="w-full" />
      </div>
      <div className="mt-3 mb-4 min-h-[18px]">
        <Check />
      </div>
      <div ref={list} className="flex flex-col gap-4">
        {items?.length === 0 && !log.more && (
          <EmptyState
            size="compact"
            title={agentId || projectId ? 'Nothing matches these filters' : 'Nothing in the log yet'}
            description={agentId || projectId ? 'Choose another agent or project.' : 'Every request and use, and what you do here, will be listed.'}
          />
        )}
        <Rows log={log} items={items} data={data} withEntry headings="h2" />
      </div>
    </>
  );
}

const useKeepPlace = (list: { current: HTMLElement | null }) => useCallback((update: () => void) => keepPlace(list.current, update), [list]);
const useItems = ({ rows }: VaultLogData): LogItem[] | undefined => useMemo(() => (rows ? toItems(rows) : undefined), [rows]);

function Rows({ log, items, data, withEntry = false, headings }: { log: VaultLogData; items: LogItem[] | undefined; data: VaultEntries; withEntry?: boolean; headings: 'h2' | 'h3' }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  if (log.error !== undefined) return <EmptyState size="compact" icon="warning" title="The log could not be read" description={log.error} action={<Button onClick={log.retry}>Try again</Button>} />;
  if (!items) return <Spinner className="self-center py-6" />;
  // Not known until the entries are here.
  const removed = (id: string) => data.entries !== null && !data.damagedIds.includes(id) && !data.entries.some((e) => e.id === id);
  return (
    <>
      {byDay(items).map((day) => (
        <section key={day.key} aria-label={day.day} className="flex flex-col gap-2">
          <SectionLabel as={headings}>{day.day}</SectionLabel>
          <ul className="list-none m-0 p-0 rounded-lg border border-line-2 bg-card overflow-hidden">
            {day.items.map((item) => (
              <LogRow
                key={item.key}
                item={item}
                open={open.has(item.key)}
                onToggle={() => toggle(item.key)}
                withEntry={withEntry}
                removed={removed}
                access={data.access}
                exists={(agent) => log.existing.has(agent)}
              />
            ))}
          </ul>
        </section>
      ))}
      {log.more && (
        <Button size={32} loading={log.loading} onClick={log.loadMore} className="self-center">
          Show older
        </Button>
      )}
    </>
  );
}

/** More places than this are counted. */
const PROBLEMS_SHOWN = 3;

/** Whether the log is as it was written, looked at when it is opened. `onlyProblems`: says nothing when it is. */
function Check({ onlyProblems }: { onlyProblems?: boolean }) {
  const [problems, setProblems] = useState<VaultLogProblem[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let alive = true;
    oide.invoke('vault.checkLog', undefined).then(
      (r) => alive && setProblems(r.problems),
      (err: unknown) => alive && ipcErrorCode(err) !== 'locked' && setError(ipcErrorMessage(err)),
    );
    return () => void (alive = false);
  }, []);
  if (error !== undefined) return <p className="m-0 text-[12px] leading-[1.45] text-warn">The log could not be checked: {error}</p>;
  if (!problems?.length) {
    return onlyProblems ? null : (
      <div role="status" className="flex items-center gap-1.5 text-[12px] leading-[1.45] text-ink-3">
        {problems && (
          <>
            <Icon name="check" size={14} className="shrink-0 text-ok" />
            Checked: no row was changed or is missing.
          </>
        )}
      </div>
    );
  }
  const more = problems.length - PROBLEMS_SHOWN;
  return (
    <div role="alert" className="flex gap-2.5 items-start px-3 py-2.5 rounded-lg border border-bad-line bg-bad-bg text-[12.5px] leading-[1.45] text-ink-2">
      <Icon name="warning" size={16} className="shrink-0 mt-px text-bad" />
      <span>
        <b className="block font-semibold text-ink">The log does not add up</b>
        {problems.slice(0, PROBLEMS_SHOWN).map((p, i) => {
          const times = problemTimes(p);
          return (
            <span key={i} className="block">
              At least one row {times && `${times} `}was changed or removed outside oIDE.
            </span>
          );
        })}
        {more > 0 && <span className="block">And at {more === 1 ? 'one more place' : `${more} more places`}.</span>}
      </span>
    </div>
  );
}
