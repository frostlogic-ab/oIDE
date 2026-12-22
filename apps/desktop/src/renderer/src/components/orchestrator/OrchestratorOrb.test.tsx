// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { OrchestratorLook } from '../../stores/orchestrator';
import { ORB_MAX_SCALE, OrchestratorOrb } from './OrchestratorOrb';

const LOOKS: OrchestratorLook[] = ['off', 'idle', 'listening', 'thinking', 'speaking', 'driving', 'paused', 'confirm', 'error'];

function draw(look: OrchestratorLook, level = 0) {
  cleanup();
  render(<OrchestratorOrb look={look} level={level} />);
  const orb = screen.getByTestId('orchestrator-orb');
  const classes = [orb, ...orb.querySelectorAll<HTMLElement>('*')].flatMap((el) => [...el.classList]);
  return {
    orb,
    scale: Number(orb.style.getPropertyValue('--orb-scale')),
    animations: [...new Set(classes.filter((c) => c.includes('animate-')))].sort(),
    classes,
    still: screen.getAllByTestId('orchestrator-orb-ring').map((r) => r.style.transform),
  };
}

afterEach(cleanup);

describe('OrchestratorOrb', () => {
  it('grows with the microphone level while listening, up to 1.25x', () => {
    const scales = [0, 0.1, 0.2, 0.4].map((level) => draw('listening', level).scale);
    expect(scales[0]).toBe(1);
    for (let i = 1; i < scales.length; i++) expect(scales[i]).toBeGreaterThan(scales[i - 1]!);
    for (const level of [0.4, 0.6, 1, 7]) expect(draw('listening', level).scale).toBe(ORB_MAX_SCALE);
    expect(ORB_MAX_SCALE).toBe(1.25);
  });

  it('grows with its own voice while speaking, up to 1.25x, and settles in a pause', () => {
    const scales = [0, 0.3, 0.6, 1].map((level) => draw('speaking', level).scale);
    expect(scales[0]).toBe(1);
    for (let i = 1; i < scales.length; i++) expect(scales[i]).toBeGreaterThan(scales[i - 1]!);
    expect(scales.at(-1)).toBe(ORB_MAX_SCALE);
    expect(draw('speaking', 7).scale).toBe(ORB_MAX_SCALE);
    // Dimmer in a pause, only with motion allowed.
    const { orb } = draw('speaking', 0);
    expect(Number(orb.style.getPropertyValue('--orb-glow'))).toBeLessThan(Number(draw('speaking', 1).orb.style.getPropertyValue('--orb-glow')));
    expect([...orb.classList].filter((c) => c.includes('opacity-'))).toEqual(['motion-safe:opacity-[var(--orb-glow)]']);
    // Still not the listening circle at the same level.
    expect(draw('speaking', 1).orb.dataset.shape).not.toBe(draw('listening', 1).orb.dataset.shape);
  });

  it.each(LOOKS.filter((l) => l !== 'listening' && l !== 'speaking'))('ignores the level when %s', (look) => {
    expect(draw(look, 1).scale).toBe(1);
  });

  it.each<[OrchestratorLook, string[]]>([
    ['off', []],
    ['idle', ['breathe', 'spin', 'tilt']],
    ['listening', []],
    ['thinking', ['spin', 'tilt']],
    ['speaking', ['ripple']],
    ['driving', ['breathe', 'spin', 'tilt']],
    ['paused', []],
    ['confirm', ['breathe', 'spin', 'tilt']],
    ['error', []],
  ])('moves as %s should', (look, names) => {
    expect(draw(look).animations).toEqual(names.map((n) => `motion-safe:animate-orch-${n}`));
  });

  it('twists faster when thinking than when idle', () => {
    const seconds = (look: OrchestratorLook) => {
      draw(look);
      return screen.getAllByTestId('orchestrator-orb-ring').map((r) => parseFloat(r.style.animationDuration));
    };
    const idle = seconds('idle');
    seconds('thinking').forEach((s, i) => expect(s).toBeLessThan(idle[i]!));
  });

  it('with reduced motion moves and scales nothing, and listening, thinking and speaking stand still in their own shapes', () => {
    for (const look of LOOKS) {
      // Every class that animates, scales or eases applies only with motion allowed.
      const moving = draw(look, 1).classes.filter((c) => /(^|:)(animate|scale|transition)-/.test(c));
      expect(moving.filter((c) => !c.startsWith('motion-safe:')), look).toEqual([]);
    }
    const shapes = (['idle', 'listening', 'thinking', 'speaking'] as const).map((look) => draw(look).still.join());
    expect(new Set(shapes).size).toBe(4);
  });

  it('is decorative and follows the accent colour', () => {
    const { orb } = draw('idle');
    expect(orb.getAttribute('aria-hidden')).toBe('true');
    expect(orb.innerHTML).toContain('var(--color-accent)');
  });
});
