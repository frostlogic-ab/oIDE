/**
 * How long each start-up phase takes (reliability.md › Startup phases). Main marks the end of each
 * phase in order; a phase lasts from the previous mark (or the timer's start) to its own mark, so
 * the phases always add up to the total. Names and milliseconds only: never paths or other data.
 */

export interface StartupPhase {
  phase: string;
  ms: number;
}

export interface StartupSummary {
  phases: StartupPhase[];
  totalMs: number;
}

export class StartupTimer {
  private readonly start: number;
  private readonly now: () => number;
  private readonly marks: { phase: string; at: number }[] = [];

  /**
   * `start`: when the first phase began (0 = the process's start, `performance.now()`'s origin).
   * `now`: the clock, `performance.now()` (tests pass their own).
   */
  constructor(opts: { start?: number; now?: () => number } = {}) {
    this.now = opts.now ?? (() => performance.now());
    this.start = opts.start ?? this.now();
  }

  /** Ends the phase `phase` now; returns how long it took. A name may repeat (each mark is kept). */
  mark(phase: string): number {
    const at = this.now();
    const ms = at - this.last();
    this.marks.push({ phase, at });
    return ms;
  }

  /** Ms from the first mark named `from` to the first mark named `to` (undefined when either is missing). */
  between(from: string, to: string): number | undefined {
    const a = this.marks.find((m) => m.phase === from);
    const b = this.marks.find((m) => m.phase === to);
    return a && b ? b.at - a.at : undefined;
  }

  summary(): StartupSummary {
    let prev = this.start;
    const phases = this.marks.map((m) => {
      const ms = m.at - prev;
      prev = m.at;
      return { phase: m.phase, ms };
    });
    return { phases, totalMs: this.last() - this.start };
  }

  /** One short line for the main log: `whenReady 812 · hardenApp 3 · …` (whole ms). */
  line(): string {
    return this.summary()
      .phases.map((p) => `${p.phase} ${Math.round(p.ms)}`)
      .join(' · ');
  }

  private last(): number {
    return this.marks.at(-1)?.at ?? this.start;
  }
}
