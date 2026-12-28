import { useEffect } from 'react';
import type { Scope } from '@oide/protocol';
import { cn } from '@oide/ui';
import { StatusMark } from '../../../components/StatusMark';
import { LINE_STEPS, lineParts, marksOf, type LineMark, type LinePart, type LineStep } from '../../../lib/line';
import { useRowText } from '../../../lib/phone';
import { trackLineChipPinned } from '../../../lib/telemetry';
import { useWall } from '../wallState';
import { COLUMNS } from './LineColumn';
import { RIVER_HEIGHT, RIVER_WIDTH, riverBody, riverLayer } from './riverPath';
import { useLandedShown } from './useLineHistory';
import { useMarkCounts } from './useMarks';

/** The body's colour along the steps: level inside a step, a blend between two. */
const STOPS: ReadonlyArray<[offset: number, className: string]> = [
  [0, '[stop-color:var(--color-line-4)]'],
  [0.125, '[stop-color:var(--color-line-4)]'],
  [0.19, '[stop-color:var(--color-river-working)]'],
  [0.56, '[stop-color:var(--color-river-working)]'],
  [0.66, '[stop-color:var(--color-river-checking)]'],
  [0.74, '[stop-color:var(--color-river-ready)]'],
  [0.85, '[stop-color:var(--color-river-ready)]'],
  [0.885, '[stop-color:var(--color-line-4)]'],
  [1, '[stop-color:var(--color-line-4)]'],
];

/** The layers inside Working, drawn in this order: each lies on the one before, so its agents are counted in that one too. */
const LAYERS: ReadonlyArray<{ marks: readonly LineMark[]; fill?: string; className?: string }> = [
  { marks: ['failing', 'vault', 'permission', 'question', 'stopped', 'limit', 'failed'], className: 'fill-river-stuck' },
  { marks: ['vault', 'permission', 'question', 'stopped', 'limit', 'failed'], fill: 'url(#river-needs)' },
  { marks: ['stopped'], className: 'fill-bad' },
];

const EASE = 'motion-safe:transition-[d] motion-safe:duration-300 motion-safe:ease-out';

/**
 * The picture of the line above its columns: one body as thick as the work in each step, the agents that are stuck as
 * layers inside Working, the count of each step, and the status chips. By touch and on a phone (`useRowText`) the chips are
 * not on the picture but in a row under it (`RiverChips`). Subscribes to the counts only.
 */
export function River({ scope, query }: { scope: Scope; query: string }) {
  const live = useMarkCounts(scope, query);
  // Not read yet: the river has no number there, and claims none.
  const landed = useLandedShown(scope, query)?.length;
  const of = (marks: readonly LineMark[]) => marks.reduce((sum, mark) => sum + live[mark], 0);
  const steps: Record<LineStep, number | undefined> = {
    queued: live.queued,
    working: of(lineParts('working').map((p) => p.mark)),
    checking: of(lineParts('checking').map((p) => p.mark)),
    ready: of(marksOf('ready')),
    landed,
  };
  const working = steps.working ?? 0;
  const known = LINE_STEPS.filter((step) => steps[step] !== undefined);

  const pinned = useWall((s) => s.pinned);
  const pinEmpty = pinned !== null && live[pinned] === 0;
  useEffect(() => {
    if (pinEmpty) useWall.getState().pin(null);
  }, [pinEmpty]);

  const chipsBelow = useRowText();

  return (
    <div className={cn('relative shrink-0 @max-[705px]/wall:h-[84px]', chipsBelow ? 'h-[84px]' : 'h-28')} data-testid="river">
      <svg
        role="img"
        aria-label={`Agents in each step: ${known.map((step) => `${COLUMNS[step].title} ${steps[step]}`).join(', ')}`}
        viewBox={`0 0 ${RIVER_WIDTH} ${RIVER_HEIGHT}`}
        preserveAspectRatio="none"
        className="block w-full h-full"
      >
        <defs>
          <linearGradient id="river-body">
            {STOPS.map(([offset, className]) => (
              <stop key={offset} offset={offset} className={className} />
            ))}
          </linearGradient>
          <pattern id="river-needs" width="7" height="7" patternUnits="userSpaceOnUse">
            <rect width="7" height="7" className="fill-river-needs" />
            <path d="M-1 8L8 -1" strokeWidth="1.6" className="stroke-river-needs-line" />
          </pattern>
        </defs>
        <path d={riverBody({ ...steps, landed: landed ?? 0 } as Record<LineStep, number>)} fill="url(#river-body)" className={EASE} />
        {LAYERS.map(({ marks, fill, className }) => (
          <path key={marks.length} d={riverLayer(of(marks), working)} fill={fill} className={cn(EASE, className)} />
        ))}
      </svg>
      <div className="absolute inset-0 flex">
        {LINE_STEPS.map((step) => (
          <StepNumbers key={step} step={step} count={steps[step]} live={live} chips={!chipsBelow} />
        ))}
      </div>
    </div>
  );
}

/**
 * The widths of Working at which its chips give way (see `Chip`). The chips of a plan limit, of turns that ended, of failed
 * work and of the Vault are there only while they have agents: the others then get shorter earlier. `failedAnd`: failed, and one of the first two; `vaultAnd`: the Vault, and one of the other three; `vaultFew`: the Vault, and at most two chips beside it, whichever they are.
 */
const ROOM = {
  five: { gap: '@max-[190px]:gap-0', chip: '@max-[610px]:px-[7px] @max-[190px]:px-px @max-[190px]:gap-px', label: '@max-[588px]:hidden', short: '@max-[588px]:inline @max-[520px]:hidden', running: '@max-[240px]:hidden', ended: '', failing: '', limit: '' },
  limit: { gap: '@max-[262px]:gap-0', chip: '@max-[722px]:px-[7px] @max-[262px]:px-px @max-[262px]:gap-px', label: '@max-[704px]:hidden', short: '@max-[704px]:inline @max-[608px]:hidden', running: '@max-[335px]:hidden', ended: '', failing: '@max-[180px]:hidden', limit: '' },
  ended: { gap: '@max-[190px]:gap-0', chip: '@max-[734px]:px-[7px] @max-[190px]:px-px @max-[190px]:gap-px', label: '@max-[716px]:hidden', short: '@max-[716px]:inline @max-[620px]:hidden', running: '@max-[335px]:hidden', ended: '@max-[262px]:hidden', failing: '', limit: '' },
  both: { gap: '@max-[262px]:gap-0', chip: '@max-[850px]:px-[5px] @max-[262px]:px-px @max-[262px]:gap-px', label: '@max-[825px]:hidden', short: '@max-[825px]:inline @max-[676px]:hidden', running: '@max-[394px]:hidden', ended: '@max-[335px]:hidden', failing: '@max-[180px]:hidden', limit: '' },
  failed: { gap: '@max-[240px]:gap-0', chip: '@max-[762px]:px-[7px] @max-[240px]:px-px @max-[240px]:gap-px', label: '@max-[746px]:hidden', short: '@max-[746px]:inline @max-[616px]:hidden', running: '@max-[290px]:hidden', ended: '', failing: '@max-[180px]:hidden', limit: '' },
  failedAnd: { gap: '@max-[290px]:gap-0', chip: '@max-[885px]:px-[5px] @max-[290px]:px-px @max-[290px]:gap-px', label: '@max-[840px]:hidden', short: '@max-[840px]:inline @max-[684px]:hidden', running: '@max-[340px]:hidden', ended: '@max-[215px]:hidden', failing: '@max-[180px]:hidden', limit: '@max-[180px]:hidden' },
  all: { gap: '@max-[290px]:gap-0', chip: '@max-[990px]:px-[5px] @max-[290px]:px-px @max-[290px]:gap-px', label: '@max-[942px]:hidden', short: '@max-[942px]:inline @max-[762px]:hidden', running: '@max-[390px]:hidden', ended: '@max-[340px]:hidden', failing: '@max-[215px]:hidden', limit: '@max-[180px]:hidden' },
  vaultFew: { gap: '', chip: '', label: '@max-[446px]:hidden', short: '@max-[446px]:inline @max-[362px]:hidden', running: '', ended: '', failing: '', limit: '' },
  vault: { gap: '@max-[240px]:gap-0', chip: '@max-[776px]:px-[7px] @max-[240px]:px-px @max-[240px]:gap-px', label: '@max-[760px]:hidden', short: '@max-[760px]:inline @max-[660px]:hidden', running: '@max-[336px]:hidden', ended: '', failing: '@max-[180px]:hidden', limit: '' },
  vaultAnd: { gap: '@max-[290px]:gap-0', chip: '@max-[930px]:px-[5px] @max-[290px]:px-px @max-[290px]:gap-px', label: '@max-[890px]:hidden', short: '@max-[890px]:inline @max-[735px]:hidden', running: '@max-[364px]:hidden', ended: '@max-[215px]:hidden', failing: '@max-[215px]:hidden', limit: '@max-[180px]:hidden' },
  vaultMore: { gap: '@max-[340px]:gap-0', chip: '@max-[1150px]:px-[5px] @max-[340px]:px-px @max-[340px]:gap-px', label: '@max-[1110px]:hidden', short: '@max-[1110px]:inline @max-[905px]:hidden', running: '@max-[468px]:hidden', ended: '@max-[416px]:hidden', failing: '@max-[364px]:hidden', limit: '@max-[230px]:hidden' },
};

function roomFor(live: Record<LineMark, number>): (typeof ROOM)['five'] {
  const limit = live.limit > 0;
  const ended = live.ended > 0;
  if (live.vault > 0 && lineParts('working').filter((p) => live[p.mark] > 0).length <= 3) return ROOM.vaultFew;
  if (live.vault > 0) return [ROOM.vault, ROOM.vaultAnd][[limit, ended, live.failed > 0].filter(Boolean).length] ?? ROOM.vaultMore;
  if (live.failed > 0) return limit && ended ? ROOM.all : limit || ended ? ROOM.failedAnd : ROOM.failed;
  return limit && ended ? ROOM.both : limit ? ROOM.limit : ended ? ROOM.ended : ROOM.five;
}

/** A step's count, and its chips below it. The width of this box decides how much the chips say. */
function StepNumbers({ step, count, live, chips }: { step: LineStep; count: number | undefined; live: Record<LineMark, number>; chips: boolean }) {
  const working = step === 'working';
  const parts = chips ? lineParts(step).filter((p) => live[p.mark] > 0) : [];
  const room = roomFor(live);
  // Checking and Finished are too narrow for three chips in a row: with one that needs the person their number moves up, as Working's, and they wrap.
  const wraps = step === 'ready' || (step === 'checking' && live.unchecked > 0);
  return (
    <div className={cn('@container relative min-w-0 basis-0 flex flex-col items-center', working ? 'grow-3' : 'grow', ((working && chips) || (wraps && parts.length > 0)) ? 'pt-3.5 gap-[7px] @max-[705px]/wall:pt-3 @max-[705px]/wall:gap-1' : 'justify-center')}>
      {/* The picture's name has the counts, in words. */}
      <span aria-hidden="true" data-testid={`count-${step}`} className="text-[18px] font-semibold tracking-[-0.01em] tabular-nums @max-[705px]/wall:text-[14px]">
        {count}
      </span>
      {parts.length > 0 && (
        <div role="group" aria-label={`${COLUMNS[step].title}, by status`} className={cn('flex gap-[5px] @max-[705px]/wall:gap-[3px]', working && room.gap, !working && (wraps ? 'flex-wrap justify-center gap-y-0.5' : 'absolute bottom-3 @max-[705px]/wall:hidden'))}>
          {parts.map((part) => (
            <Chip key={part.mark} part={part} count={live[part.mark]} step={step} room={room} among={parts.length} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * By touch and on a phone: every chip in its full words, in one row that scrolls sideways and fades out at the right,
 * where more can follow. The room after the last chip brings it out of the fade.
 */
export function RiverChips({ scope, query }: { scope: Scope; query: string }) {
  const shown = useRowText();
  const live = useMarkCounts(scope, query);
  const steps = LINE_STEPS.map((step) => ({ step, parts: lineParts(step).filter((p) => live[p.mark] > 0) })).filter((s) => s.parts.length > 0);
  if (!shown || !steps.length) return null;
  return (
    <div data-testid="river-chips" className="shrink-0 flex gap-2 overflow-x-auto pl-4 pr-10 py-2 [mask-image:linear-gradient(to_right,#000_calc(100%-40px),transparent)]">
      {steps.map(({ step, parts }) => (
        <div key={step} role="group" aria-label={`${COLUMNS[step].title}, by status`} className="shrink-0 flex gap-2">
          {parts.map((part) => (
            <Chip key={part.mark} part={part} count={live[part.mark]} step={step} among={parts.length} />
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * Hover or focus lights up the chip's agents, a click keeps them lit. The widths at which its label gets shorter leave room
 * for every chip of the step with a two-digit count. Narrow, a chip is its mark and number: Checking's have no mark, but for
 * the one that needs the person, so they go, and Running's, then Turn ended's, give way when they would not all fit. Beside
 * the Projects sidebar in a zoomed window the others close up, so they do not reach the counts of the steps next to Working;
 * with a plan limit or failed work Failing's gives way there too, and with both the plan limit's. Finished's all have a mark;
 * of more than two only mark and number show, and of all five Being fixed gives way when narrow, so they stay on the river.
 * Without `room` it is in the row under the river, where every chip has its mark and all its words.
 */
function Chip({ part, count, step, room, among }: { part: LinePart; count: number; step: LineStep; room?: (typeof ROOM)['five']; among: number }) {
  const { mark } = part;
  const pinned = useWall((s) => s.pinned === mark);
  const working = step === 'working';
  const marked = !room || working || step === 'ready' || mark === 'unchecked';
  const terse = !!room && step === 'ready' && among > 2;
  const name = `${count} ${part.label(count)}`;
  const { point, unpoint, pin } = useWall.getState();
  // A chip that goes away under the pointer gets no leave event.
  useEffect(() => () => useWall.getState().unpoint(mark), [mark]);
  return (
    <button
      type="button"
      data-chip={mark}
      aria-pressed={pinned}
      aria-label={name}
      title={name}
      onPointerEnter={() => point(mark)}
      onPointerLeave={() => unpoint(mark)}
      onFocus={() => point(mark)}
      onBlur={() => unpoint(mark)}
      onClick={() => {
        pin(pinned ? null : mark);
        if (!pinned) trackLineChipPinned(mark);
      }}
      className={cn(
        'inline-flex items-center gap-[5px] border rounded-full text-ink-2 whitespace-nowrap hover:border-line-hover hover:bg-ground hover:text-ink',
        room
          ? cn(
              'h-[22px] text-[11px]',
              working ? `px-2 @max-[705px]/wall:h-5 @max-[705px]/wall:px-[5px] @max-[705px]/wall:gap-[3px] ${room.chip}` : 'px-[5px]',
              !working && (marked ? '@max-[705px]/wall:h-5 @max-[705px]/wall:gap-[3px] @max-[60px]:px-px' : '@max-[705px]/wall:hidden'),
              // Two side by side, or they would reach past the river.
              step === 'ready' && '@max-[90px]:px-px @max-[90px]:gap-px',
              mark === 'fixing' && among > 4 && '@max-[705px]/wall:hidden',
              mark === 'running' && room.running,
              mark === 'ended' && room.ended,
              mark === 'failing' && room.failing,
              mark === 'limit' && room.limit,
            )
          : 'shrink-0 h-8 touch:h-11 px-3 text-[12.5px]',
        pinned ? 'border-line-hover bg-ground text-ink' : room ? cn('border-transparent', marked ? 'bg-ground/82' : 'bg-transparent') : 'border-line-2 bg-card',
      )}
    >
      {marked && <StatusMark mark={mark} />}
      <b className="font-semibold text-ink tabular-nums">{count}</b>
      {!room && <span>{part.label(count)}</span>}
      {room && !terse && (
        <>
          <span className={working ? room.label : '@max-[180px]:hidden @max-[705px]/wall:hidden'}>{part.label(count)}</span>
          <span className={working ? `hidden ${room.short}` : 'hidden @min-[705px]/wall:@max-[180px]:inline'}>{part.short(count)}</span>
        </>
      )}
    </button>
  );
}
