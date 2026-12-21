// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseFeatureFile } from '@oide/protocol';
import { SCREENS } from './registry';

/**
 * Every screen in the registry has a feature file the orchestrator reads (wiki orchestrator.md › The feature map and
 * project status): a new screen without one fails here. The rest of the feature map's checks are main's
 * `services/orchestrator-features.test.ts`.
 */
const FEATURES = import.meta.glob<string>('../../../../resources/orchestrator/features/*.md', { query: '?raw', import: 'default', eager: true });

describe('the screen registry and the feature map', () => {
  it('every screen is covered by a feature file, and every screen a file names is registered', () => {
    const covered = new Set(Object.values(FEATURES).flatMap((text) => parseFeatureFile(text).meta.screens));
    expect(Object.keys(FEATURES).length).toBeGreaterThan(20);
    for (const id of Object.keys(SCREENS)) expect(covered, `screen "${id}" has no feature file`).toContain(id);
    for (const id of covered) expect(Object.keys(SCREENS), `a feature file names the screen "${id}"`).toContain(id);
  });
});
