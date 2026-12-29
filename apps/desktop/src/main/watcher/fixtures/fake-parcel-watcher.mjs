// `node --import …/fake-parcel-watcher.mjs watch-worker.ts`: the real watch-worker.ts in a real Node process, with the
// real `@parcel/watcher` except for folders with these names (watcher-process.test.ts), which fail as it can:
//   blocked      the calling thread blocks forever, as when its backend is destroyed; `<dir>/is-blocked` says it began
//   no-space     the subscribe fails, as with ENOSPC
//   never-ready  the subscribe never ends
//   never-closed the unsubscribe never ends, while the process still answers
//   env          the subscribe fails with the names of the process's environment variables
import { writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { basename, join } from 'node:path';

const real = createRequire(import.meta.url)('@parcel/watcher');
const never = new Promise(() => {});

globalThis.fakeParcelWatcher = {
  async subscribe(dir, ...rest) {
    switch (basename(dir)) {
      case 'blocked':
        writeFileSync(join(dir, 'is-blocked'), '');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
        break;
      case 'no-space':
        throw new Error(`inotify_add_watch on '${dir}' failed: No space left on device`);
      case 'never-ready':
        return never;
      case 'never-closed':
        return { unsubscribe: () => never };
      case 'env':
        throw new Error(JSON.stringify(Object.keys(process.env)));
    }
    return real.subscribe(dir, ...rest);
  },
};

registerHooks({
  resolve: (specifier, context, next) => (specifier === '@parcel/watcher' ? { url: 'fake:parcel-watcher', format: 'module', shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) =>
    url === 'fake:parcel-watcher' ? { format: 'module', source: 'export const subscribe = globalThis.fakeParcelWatcher.subscribe;', shortCircuit: true } : next(url, context),
});
