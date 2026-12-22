import type { CSSProperties } from 'react';
import { cn } from '@oide/ui';
import type { OrchestratorLook } from '../../stores/orchestrator';

/** The circle's size at full level (the microphone's or its own voice's), times its size in silence. */
export const ORB_MAX_SCALE = 1.25;

/** How the rings lie: turning loops, the same twisted tighter, one open circle, or circles inside each other. */
type Shape = 'loops' | 'twist' | 'circle' | 'ripple';
/** What moves (only with motion allowed). */
type Motion = 'still' | 'turn' | 'fast' | 'level' | 'ripple';

const DRAWING: Record<OrchestratorLook, { shape: Shape; motion: Motion }> = {
  off: { shape: 'loops', motion: 'still' },
  idle: { shape: 'loops', motion: 'turn' },
  listening: { shape: 'circle', motion: 'level' },
  thinking: { shape: 'twist', motion: 'fast' },
  speaking: { shape: 'ripple', motion: 'ripple' },
  driving: { shape: 'loops', motion: 'turn' },
  paused: { shape: 'loops', motion: 'still' },
  confirm: { shape: 'loops', motion: 'turn' },
  error: { shape: 'loops', motion: 'still' },
};

/**
 * The three rings. `angle` (deg) is where each lies; `spin` and `tilt` are the seconds of one turn and one tilt, none a
 * multiple of another, so together they read as one loop that never repeats itself. `still` is its size in the ripple's
 * still shape.
 */
const RINGS = [
  { angle: 0, spin: 11, tilt: 4.3, reverse: false, still: 1, color: 'var(--color-accent)' },
  { angle: 60, spin: 14, tilt: 5.9, reverse: true, still: 0.68, color: 'color-mix(in srgb, var(--color-accent) 80%, white)' },
  { angle: 120, spin: 17, tilt: 7.1, reverse: false, still: 0.36, color: 'color-mix(in srgb, var(--color-accent) 60%, white)' },
];

/** Thinking turns this many times faster than idle. */
const FAST = 5;
const RIPPLE_SECONDS = 1.8;

/**
 * The level (0..1) as the circle's scale: the microphone's with the gain of the voice pill's meter (VoicePill.tsx), its
 * own voice's as it is (speechLevel.ts already scales it).
 */
export function orbScale(look: OrchestratorLook, level: number): number {
  if (look !== 'listening' && look !== 'speaking') return 1;
  const gain = look === 'listening' ? 2.5 : 1;
  return 1 + (ORB_MAX_SCALE - 1) * Math.min(1, Math.max(0, level * gain));
}

/** How bright the ripple is while speaking: dim in a pause, full on a loud syllable (its rings never stop, so size alone hides a pause). */
export function orbGlow(level: number): number {
  return 0.5 + 0.5 * Math.min(1, Math.max(0, level));
}

function stillTransform(shape: Shape, still: number): string {
  if (shape === 'loops') return 'rotateX(50deg)';
  if (shape === 'twist') return 'rotateX(72deg)';
  return `scale(${shape === 'ripple' ? still : 1})`;
}

/**
 * The orchestrator as a circle of light: thin rings in the accent colour that turn in 3D (wiki orchestrator.md › The top
 * bar button). Decorative: whoever holds it names the state. It is on every screen all day, so it moves only by CSS
 * keyframes on `transform` and `opacity` (`--animate-orch-*` in packages/ui/src/tokens.css), always `motion-safe`; with
 * reduced motion each shape stands still.
 */
export function OrchestratorOrb({ look, level = 0, size = 24 }: { look: OrchestratorLook; level?: number; size?: number }) {
  const { shape, motion } = DRAWING[look];
  const turning = motion === 'turn' || motion === 'fast';
  const speed = motion === 'fast' ? FAST : 1;
  return (
    <span
      aria-hidden="true"
      data-testid="orchestrator-orb"
      data-shape={shape}
      style={{ width: size, height: size, '--orb-scale': orbScale(look, level), '--orb-glow': orbGlow(level) } as CSSProperties}
      className={cn(
        'relative block shrink-0 pointer-events-none',
        // The level arrives every 100 ms while listening, every 50 ms while speaking: the transition fills the gap.
        'motion-safe:scale-[var(--orb-scale)] motion-safe:transition-[scale,opacity] motion-safe:ease-out',
        look === 'speaking' ? 'motion-safe:opacity-[var(--orb-glow)] motion-safe:duration-100' : 'motion-safe:duration-150',
        look === 'off' && 'opacity-45',
      )}
    >
      <span className={cn('absolute inset-0 block', motion === 'turn' && 'motion-safe:animate-orch-breathe')}>
        <span className="absolute inset-0 rounded-full bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--color-accent)_28%,transparent),transparent)]" />
        {RINGS.map((ring, i) => (
          <span
            key={ring.angle}
            className={cn('absolute inset-0 block', turning && 'motion-safe:animate-orch-spin')}
            style={{
              rotate: `${ring.angle}deg`,
              perspective: size * 3,
              ...(turning ? { animationDuration: `${ring.spin / speed}s`, animationDirection: ring.reverse ? 'reverse' : 'normal' } : {}),
            }}
          >
            <span
              data-testid="orchestrator-orb-ring"
              className={cn(
                'absolute inset-0 rounded-full border-[1.5px]',
                'shadow-[0_0_5px_color-mix(in_srgb,var(--color-accent)_55%,transparent),inset_0_0_4px_color-mix(in_srgb,var(--color-accent)_35%,transparent)]',
                'motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out',
                turning && 'motion-safe:animate-orch-tilt',
                motion === 'ripple' && 'motion-safe:animate-orch-ripple',
              )}
              style={{
                borderColor: ring.color,
                transform: stillTransform(shape, ring.still),
                // Negative delays: each ring starts part way, so they never move together.
                ...(turning ? { animationDuration: `${ring.tilt / speed}s`, animationDelay: `${(-i * ring.tilt) / speed / 3}s` } : {}),
                ...(motion === 'ripple' ? { animationDuration: `${RIPPLE_SECONDS}s`, animationDelay: `${(-i * RIPPLE_SECONDS) / RINGS.length}s` } : {}),
              }}
            />
          </span>
        ))}
      </span>
    </span>
  );
}
