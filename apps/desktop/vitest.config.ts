import { fileURLToPath } from 'node:url';
import { mergeConfig } from 'vitest/config';
import repoConfig from '../../vitest.config.js';

// Unit tests run with the repository's settings (wiki testing.md): a 20 s timeout, test/setup/env.ts and a third of the
// CPUs. Without this file, `pnpm exec vitest run src/main/…` started here found no config and ran with Vitest's
// defaults (5 s, no setup file, a worker per CPU), and tests timed out under load. Rooting the run at the repository
// makes the root config's include, exclude and setupFiles resolve as they do for `pnpm test`; the file filters given
// here still pick only the named files. `pnpm test` at the root never reads this file.
export default mergeConfig(repoConfig, {
  root: fileURLToPath(new URL('../..', import.meta.url)),
});
