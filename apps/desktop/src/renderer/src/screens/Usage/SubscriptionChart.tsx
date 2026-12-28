/**
 * Usage › Per subscription: tokens per active hour against plan-window burn per active hour, for one subscription,
 * on one indexed scale (each series over its range average ×100, so 100 is "as usual" for both). Hand-drawn SVG,
 * no chart library: per bucket a total-tokens bar in an accent tint with the cache-read bar in front of it, the burn
 * line in the status red through the buckets that have a reading, a dashed line at 100 and a tick at each reset.
 */
import { useId, useRef, useState, type MouseEvent } from 'react';
import { cn } from '@oide/ui';
import { usePhone } from '../../lib/phone';
import { PHONE_LABEL, fitLabels, fitResets, type SubscriptionChartModel } from './model';
import { Readout, useTapToRead, useWidth } from './Readout';

/** viewBox units: the SVG scales with the card, so these are about pixels on a wide window. */
const WIDE = { w: 1000, h: 250, pad: { left: 40, right: 8, top: 30, bottom: 22 } };
/** On a phone the drawing is as wide as the card, so a unit is a pixel and the text keeps its size. */
const NARROW = { h: 200, pad: { left: 32, right: 4, top: 26, bottom: 22 } };
/** Value labels need a column at least this wide (7 days and the 13 weeks of the year view; not 30 days). */
const LABEL_MIN_COLUMN = 60;

/** Text in text inks with a panel-coloured halo, so it reads on a bar, a tint or the panel alike. */
const HALO = { stroke: 'var(--color-panel)', strokeWidth: 4, strokeLinejoin: 'round' as const, paintOrder: 'stroke' as const };

export interface SubscriptionChartProps {
  model: SubscriptionChartModel;
  /** "Weekly": names the burn series in tooltips and the table. */
  windowName?: string | undefined;
  /** Bars only (Antigravity reports no quota). */
  tokensOnly?: boolean;
}

export function SubscriptionChart({ model, windowName, tokensOnly }: SubscriptionChartProps) {
  const clip = useId();
  const phone = usePhone();
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box, phone, 300);
  const { w: W, h: H, pad: PAD } = phone ? { ...NARROW, w: width } : WIDE;
  const PLOT_W = W - PAD.left - PAD.right;
  const PLOT_H = H - PAD.top - PAD.bottom;
  const BASE = PAD.top + PLOT_H;
  const { columns, max } = model;
  const tap = useTapToRead(columns.map((c) => c.key));
  const [hovered, setHover] = useState<number | null>(null);
  const hover = tap.on ? (tap.index < 0 ? null : tap.index) : hovered;
  const point = tap.on ? tap.pick : setHover;
  const n = Math.max(1, columns.length);
  const cw = PLOT_W / n;
  const totalW = Math.min(cw * 0.8, 104);
  const cacheW = totalW * 0.64;
  // The tokens label sits in the cache-read bar's foot, dark on the accent: on one line ("14.2M tok/h") in a wide bar,
  // on two ("14.2M" over "tok/h") in a narrow one, left out where it does not fit (the tooltip and table have it).
  const [oneLine, twoLines] = phone ? [72, 36] : [54, 30];
  const labelLines = (c: { cache: number }): 0 | 1 | 2 => (cacheW >= oneLine && h(c.cache) >= 18 ? 1 : cacheW >= twoLines && h(c.cache) >= twoLines ? 2 : 0);
  const labelled = cw >= LABEL_MIN_COLUMN;
  const x = (i: number) => PAD.left + cw * (i + 0.5);
  const tickEvery = Math.ceil(columns.length / 14);
  const labelSize = phone ? PHONE_LABEL : 10.5;
  const xLabels = phone
    ? fitLabels(columns.map((c) => c.label), PLOT_W).map((l) => ({ index: l.index, at: PAD.left + l.center }))
    : columns.flatMap((_, i) => ((columns.length - 1 - i) % tickEvery === 0 ? [{ index: i, at: x(i) }] : []));
  const resetsAt = model.resets.map((p) => PAD.left + cw * p);
  const resetLabels = phone ? fitResets(resetsAt, W) : resetsAt.map((rx) => rx + 4);
  const y = (v: number) => PAD.top + PLOT_H * (1 - Math.min(v, max) / max);
  const h = (v: number) => (v > 0 ? Math.max(2, BASE - y(v)) : 0);
  const burnName = `${windowName ?? 'Quota'} quota burn per hour`;
  const showBurn = !tokensOnly && model.hasBurn;
  const active = hover !== null ? columns[hover] : undefined;
  const activeText = active && `${active.label} · ${active.activeHours} active ${active.activeHours === 1 ? 'hour' : 'hours'}`;
  const tapNear = (e: MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = r.width / W;
    tap.pickNear(e.clientX, r.left + PAD.left * px, PLOT_W * px);
  };

  return (
    <div ref={box} className="relative" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="group" aria-label="Tokens per hour against quota burn per hour" data-testid="subscription-chart" onClick={tap.on ? tapNear : undefined}>
        <defs>
          <clipPath id={clip}>
            <rect x={0} y={0} width={W} height={BASE} />
          </clipPath>
        </defs>
        {/* y axis: 0, half, top; recessive grid */}
        <g aria-hidden="true">
          {[max, max / 2, 0].map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--color-line-3)' : 'var(--color-line)'} strokeWidth={1} />
              {/* The 100 label wins over a tick label right next to it. */}
              {(t === 100 || Math.abs(y(t) - y(100)) >= 14) && (
                <text x={PAD.left - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={labelSize} className="font-mono" fill="var(--color-ink-3)">
                  {Math.round(t)}
                </text>
              )}
            </g>
          ))}
          {/* The range average of every series. */}
          <line x1={PAD.left} x2={W - PAD.right} y1={y(100)} y2={y(100)} stroke="var(--color-ink-4)" strokeWidth={1} strokeDasharray="4 4" data-testid="subscription-average" />
          {max / 2 !== 100 && max !== 100 && (
            <text x={PAD.left - 6} y={y(100)} dy="0.32em" textAnchor="end" fontSize={labelSize} className="font-mono" fill="var(--color-ink-3)">
              100
            </text>
          )}
        </g>

        {/* Bars: the total behind, the cache reads (a part of it) in front. Rounded tops, flat on the baseline (clipped). */}
        <g clipPath={`url(#${clip})`}>
          {columns.map((c, i) => (
            <g key={c.key} data-testid="subscription-bucket" className={cn('transition-opacity', hover !== null && hover !== i && 'opacity-55')}>
              <rect data-testid="subscription-total" data-index={c.total} x={x(i) - totalW / 2} y={BASE - h(c.total)} width={totalW} height={h(c.total) + (c.total > 0 ? 4 : 0)} rx={4} fill="var(--color-accent)" fillOpacity={0.32} />
              <rect
                data-testid="subscription-cache"
                data-index={c.cache}
                x={x(i) - cacheW / 2}
                y={BASE - h(c.cache)}
                width={cacheW}
                height={h(c.cache) + (c.cache > 0 ? 4 : 0)}
                rx={4}
                fill="var(--color-accent)"
                stroke="var(--color-panel)"
                strokeWidth={c.cache > 0 ? 2 : 0}
                paintOrder="stroke"
              />
            </g>
          ))}
        </g>

        {/* Tokens per hour at the foot of each bar. */}
        {labelled &&
          columns.map((c, i) => {
            const lines = c.total > 0 ? labelLines(c) : 0;
            if (!lines) return null;
            return (
              <text key={c.key} x={x(i)} y={BASE - 6} textAnchor="middle" fontSize={phone ? PHONE_LABEL : 10} fontWeight={600} fill="var(--color-on-accent)" aria-hidden="true" data-testid="subscription-tokens-label">
                {lines === 1 ? (
                  c.totalText
                ) : (
                  <>
                    <tspan x={x(i)} dy="-1.15em">
                      {c.totalText.replace(/ tok\/h$/, '')}
                    </tspan>
                    <tspan x={x(i)} dy="1.15em">
                      tok/h
                    </tspan>
                  </>
                )}
              </text>
            );
          })}

        {/* Burn: a line through each run of buckets with a reading, a gap where there was none. */}
        {showBurn && (
          <g data-testid="subscription-burn">
            {model.segments.map((run) =>
              run.length > 1 ? (
                <polyline key={run[0]} points={run.map((i) => `${x(i)},${y(columns[i]!.burn!)}`).join(' ')} fill="none" stroke="var(--color-bad)" strokeWidth={2} strokeLinejoin="round" data-testid="subscription-burn-segment" />
              ) : null,
            )}
            {columns.map((c, i) =>
              c.burn !== undefined ? (
                <g key={c.key}>
                  <circle cx={x(i)} cy={y(c.burn)} r={phone && cw < 14 ? 3 : 4.5} fill="var(--color-bad)" stroke="var(--color-panel)" strokeWidth={2} data-testid="subscription-burn-dot" />
                  {labelled && (
                    <text x={x(i)} y={y(c.burn) - 10} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--color-ink)" {...HALO} data-testid="subscription-burn-label">
                      {c.burnText}
                    </text>
                  )}
                </g>
              ) : null,
            )}
          </g>
        )}

        {/* A tick and "Reset" at each reset of the window. */}
        {showBurn &&
          resetsAt.map((rx, i) => {
            const labelX = resetLabels[i];
            return (
              <g key={rx} aria-hidden="true" data-testid="subscription-reset">
                <line x1={rx} x2={rx} y1={PAD.top - 16} y2={BASE} stroke="var(--color-ink-4)" strokeWidth={1} strokeOpacity={0.35} />
                <line x1={rx} x2={rx} y1={PAD.top - 16} y2={PAD.top - 4} stroke="var(--color-ink-3)" strokeWidth={1.5} />
                {labelX !== undefined && (
                  <text x={labelX} y={PAD.top - 7} fontSize={labelSize} fill="var(--color-ink-3)">
                    Reset
                  </text>
                )}
              </g>
            );
          })}

        {/* x axis */}
        <g aria-hidden="true">
          {xLabels.map(({ index, at }) => (
            <text key={columns[index]!.key} x={at} y={BASE + 15} textAnchor="middle" fontSize={labelSize} fill="var(--color-ink-3)">
              {columns[index]!.label}
            </text>
          ))}
        </g>

        {/* Hit targets: a whole column each, wider than its bar; keyboard focus shows the same tooltip. */}
        {columns.map((c, i) => (
          <rect
            key={c.key}
            x={PAD.left + cw * i}
            y={PAD.top}
            width={cw}
            height={PLOT_H}
            fill="transparent"
            tabIndex={0}
            role="img"
            aria-label={`${c.label}: ${c.totalText} total, ${c.cacheText} cache read${showBurn ? `, ${c.burnText ?? 'no quota reading'}` : ''}`}
            onMouseEnter={() => point(i)}
            onFocus={() => point(i)}
            onBlur={() => setHover((v) => (v === i ? null : v))}
            className="outline-none focus-visible:fill-[var(--color-selected)] focus-visible:[fill-opacity:0.5]"
          />
        ))}
      </svg>

      {active && hover !== null && !tap.on && (
        <div
          role="tooltip"
          className="absolute z-10 px-2 py-1.5 rounded-md bg-raised border border-line-3 shadow-lg whitespace-nowrap pointer-events-none -translate-x-1/2"
          style={{ left: `${(x(hover) / W) * 100}%`, top: 0 }}
        >
          <div className="text-[11px] text-ink-3">{activeText}</div>
          <div className="text-[12px] text-ink font-mono">{active.totalText} total</div>
          <div className="text-[12px] text-ink-2 font-mono">{active.cacheText} cache read</div>
          {showBurn && <div className="text-[12px] text-ink-2 font-mono">{active.burnText ?? 'No quota reading'}</div>}
        </div>
      )}

      {tap.on && (
        <Readout tap={tap}>
          <div>{activeText}</div>
          {active && (
            <div className="flex flex-wrap justify-center gap-x-3 font-mono text-ink">
              <span>{active.totalText} total</span>
              <span>{active.cacheText} cache read</span>
              {showBurn && <span>{active.burnText ? `${active.burnText} quota burn` : 'No quota reading'}</span>}
            </div>
          )}
        </Readout>
      )}

      {/* The box hides it, not the table: a table ignores the width of `sr-only` and would make the page scroll sideways. */}
      <div className="sr-only">
        <table data-testid="subscription-table">
          <caption>Tokens per hour{showBurn ? ` and ${burnName.toLowerCase()}` : ''}, per period</caption>
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col">Active hours</th>
              <th scope="col">Total tokens per hour</th>
              <th scope="col">Cache-read tokens per hour</th>
              {showBurn && <th scope="col">{burnName}</th>}
            </tr>
          </thead>
          <tbody>
            {columns.map((c) => (
              <tr key={c.key}>
                <th scope="row">{c.label}</th>
                <td>{c.activeHours}</td>
                <td>{c.totalText}</td>
                <td>{c.cacheText}</td>
                {showBurn && <td>{c.burnText ?? 'No reading'}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The chart's key: swatches drawn like the marks, names in text ink. On a phone the reset lines (`resets`) too: many have no room for the word. */
export function SubscriptionLegend({ windowName, burn, resets }: { windowName?: string | undefined; burn: boolean; resets: boolean }) {
  const phone = usePhone();
  return (
    <ul className="m-0 p-0 list-none flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-ink-3" aria-label="Legend" data-testid="subscription-legend">
      <li className="flex items-center gap-1.5">
        <span className="w-3 h-2.5 rounded-[2px] bg-accent/30" aria-hidden="true" />
        Total tokens per hour
      </li>
      <li className="flex items-center gap-1.5">
        <span className="w-2 h-2.5 rounded-[2px] bg-accent" aria-hidden="true" />
        Cache-read tokens per hour
      </li>
      {burn && (
        <li className="flex items-center gap-1.5">
          <svg width="16" height="10" aria-hidden="true">
            <line x1="0" x2="16" y1="5" y2="5" stroke="var(--color-bad)" strokeWidth="2" />
            <circle cx="8" cy="5" r="3" fill="var(--color-bad)" />
          </svg>
          {windowName ?? 'Quota'} quota burn per hour
        </li>
      )}
      {phone && burn && resets && (
        <li className="flex items-center gap-1.5">
          <svg width="16" height="10" aria-hidden="true">
            <line x1="8" x2="8" y1="0" y2="10" stroke="var(--color-ink-3)" strokeWidth="1.5" />
          </svg>
          Reset of the plan window
        </li>
      )}
      <li className="flex items-center gap-1.5">
        <svg width="16" height="10" aria-hidden="true">
          <line x1="0" x2="16" y1="5" y2="5" stroke="var(--color-ink-4)" strokeWidth="1" strokeDasharray="4 3" />
        </svg>
        Range average (100)
      </li>
    </ul>
  );
}
