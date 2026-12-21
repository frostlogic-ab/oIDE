import { build } from 'rolldown';
await build({ input: 'apps/desktop/.webcheck/harness.ts', platform: 'node', external: ['electron', /^node:/], output: { file: 'apps/desktop/.webcheck/out/main.mjs', format: 'esm' } });
