// `node --import ./test/setup/ts-resolve.mjs <file>.ts`: lets plain Node (type stripping) run a
// workspace TypeScript entry whose relative imports use the `.js` suffix (ADR 0002), by resolving a
// missing `./x.js` to `./x.ts`. Tests fork helper processes from source with it (the folder-delete
// helper, @oide/git tree-delete-worker.ts); the app runs the bundled `.js`.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (err) {
      if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !/^\.\.?\//.test(specifier) || !specifier.endsWith('.js')) throw err;
      return next(`${specifier.slice(0, -3)}.ts`, context);
    }
  },
});
