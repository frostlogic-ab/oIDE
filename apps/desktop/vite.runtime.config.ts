import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * The offline preview runtime for React designs (ADR 0013): one IIFE with React, ReactDOM, Sucrase,
 * lucide-react, recharts and Tailwind's browser build, written to out/artifact-runtime/. Main serves it
 * at oide-artifact://<id>/__oide/react-runtime.js (services/artifact-preview.ts); electron-builder ships it.
 */
const root = import.meta.dirname;

export default defineConfig({
  root,
  publicDir: false,
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  // compile.ts imports Sucrase's tokenizer by its CommonJS path (what Node and Vitest load); the bundle
  // takes the ESM build `sucrase` itself resolves to, so the parser is bundled once (ADR 0046).
  resolve: { alias: [{ find: /^sucrase\/dist\/(?!esm\/|types\/)(.*)$/, replacement: 'sucrase/dist/esm/$1' }] },
  build: {
    outDir: resolve(root, 'out/artifact-runtime'),
    emptyOutDir: true,
    target: 'chrome130',
    minify: true,
    sourcemap: false,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 8000,
    lib: {
      entry: resolve(root, 'src/artifact-runtime/runtime.ts'),
      formats: ['iife'],
      name: 'OideArtifactRuntime',
      fileName: () => 'react-runtime.js',
    },
  },
});
