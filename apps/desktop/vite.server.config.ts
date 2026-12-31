import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { pdfCharacterMaps } from './pdf-cmaps';

/**
 * The web server (ADR 0025, src/server): plain Node, written to out/server/. Like the Electron main
 * build, workspace packages (`@oide/*`, TypeScript source) are bundled and only the native runtime
 * deps (node-pty, @parcel/watcher, sherpa-onnx-node) stay external. `electron` and `electron-updater` are external too:
 * nothing on the server's path imports them, except confirm.ts's guarded dynamic import, which the
 * server replaces with its own confirmation (and which fails safe when the package is missing).
 * The renderer (out/renderer) and the React preview runtime come from the desktop build.
 */
const root = import.meta.dirname;
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
const external = [...Object.keys(pkg.dependencies ?? {}), 'electron', 'electron-updater'];
const isExternal = (id: string) =>
  id.startsWith('node:') || builtinModules.includes(id) || external.some((d) => id === d || id.startsWith(`${d}/`));

export default defineConfig({
  root,
  publicDir: false,
  plugins: [pdfCharacterMaps()],
  // What's new after an update (src/main/services/whats-new.ts), as in the Electron main build.
  define: { __OIDE_CHANGELOG__: JSON.stringify(readFileSync(resolve(root, '../../CHANGELOG.md'), 'utf8')) },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: true,
    outDir: resolve(root, 'out/server'),
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    sourcemap: false,
    reportCompressedSize: false,
    rolldownOptions: {
      input: {
        index: resolve(root, 'src/server/index.ts'),
        // Extension host code runs in a child process per extension (out/server/host-process.js).
        'host-process': resolve(root, '../../packages/extension-host/src/host-process.ts'),
        // Checkouts are watched in a child process (out/server/watch-worker.js).
        'watch-worker': resolve(root, 'src/main/watcher/watch-worker.ts'),
        // web_read parses each PDF in a child process of its own (out/server/pdf-worker.js).
        'pdf-worker': resolve(root, 'src/main/pdf/pdf-worker.ts'),
        // On-device speech to text and the voice run in child processes too (out/server/stt-worker.js, tts-worker.js).
        'stt-worker': resolve(root, 'src/main/voice/stt-worker.ts'),
        'tts-worker': resolve(root, 'src/main/voice/tts-worker.ts'),
      },
      external: isExternal,
      output: { format: 'es', entryFileNames: '[name].js', chunkFileNames: 'chunks/[name]-[hash].js' },
    },
  },
});
