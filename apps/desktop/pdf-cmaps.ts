/**
 * Puts pdf.js's character maps (`pdfjs-dist/cmaps`, 1.2 MB, with Adobe's licence) next to the bundle as `pdf-cmaps/`, for the
 * PDF reader process (src/main/pdf/pdf-worker.ts). Without them many Chinese, Japanese and Korean PDFs give no text.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';

export function pdfCharacterMaps(): Plugin {
  const dir = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'cmaps');
  return {
    name: 'oide:pdf-cmaps',
    generateBundle() {
      for (const file of readdirSync(dir)) this.emitFile({ type: 'asset', fileName: `pdf-cmaps/${file}`, source: readFileSync(join(dir, file)) });
    },
  };
}
