import { transform } from 'sucrase';
import { jsxElementPositions } from './jsx-source.js';

export { jsxElementPositions } from './jsx-source.js';

/**
 * Compiling a React design for the offline preview (ADR 0013). Sucrase turns JSX / TypeScript and
 * ES imports into CommonJS; `require` resolves only the libraries bundled into the runtime. Nothing
 * here touches the network or uses eval: the caller runs the code through an inline <script>.
 */

/** A module the runtime does not bundle (shadcn's `@/components/ui/*`, a CDN URL, a local file). */
export class UnsupportedImportError extends Error {
  constructor(readonly specifier: string) {
    super(`This artifact imports ${specifier}, which oIDE's offline preview doesn't include.`);
    this.name = 'UnsupportedImportError';
  }
}

/** How a design is compiled: with the source map (ADR 0046) or without (thumbnails, captures). */
export type CompileOptions = {
  /** Emit `jsxDEV` calls with each element's line and column, for `makeJsxDevRuntime`. */
  sourceMap?: boolean;
};

/** Source → CommonJS that expects `require`, `module` and `exports`. Throws on a syntax error. */
export function compileDesign(source: string, opts: CompileOptions = {}): string {
  const code = transform(source, {
    transforms: ['jsx', 'typescript', 'imports'],
    jsxRuntime: 'automatic',
    production: !opts.sourceMap,
    filePath: 'App.tsx',
  }).code;
  return opts.sourceMap ? withColumns(code, source) : code;
}

/**
 * Adds `columnNumber` to each source object Sucrase wrote (`jsxDEV`'s argument, or `__source` for an
 * element that goes through `createElement`). If the elements found do not line up with them one for
 * one, on the same lines, no column is added anywhere and the runtime maps nothing: never a wrong
 * column, and never a reference without one.
 */
function withColumns(code: string, source: string): string {
  let positions: Array<{ line: number; column: number }>;
  try {
    positions = jsxElementPositions(source);
  } catch {
    return code;
  }
  let k = 0;
  let ok = true;
  const out = code.replace(/\{fileName: (_jsxFileName\d*), lineNumber: (\d+)\}/g, (m, name: string, line: string) => {
    const p = positions[k++];
    if (!p || p.line !== Number(line)) {
      ok = false;
      return m;
    }
    return `{fileName: ${name}, lineNumber: ${line}, columnNumber: ${p.column}}`;
  });
  return ok && k === positions.length ? out : code;
}

type JsxFactory = (type: unknown, props: Record<string, unknown>, key?: unknown) => unknown;
type JsxSource = { lineNumber?: unknown; columnNumber?: unknown };

/** `<file>:<line>:<column>` for a host element with a full source, else undefined (no map for it). */
function sourceRef(file: string, type: unknown, source: JsxSource | undefined): string | undefined {
  if (typeof type !== 'string' || !source) return undefined;
  const { lineNumber: line, columnNumber: col } = source;
  return typeof line === 'number' && typeof col === 'number' ? `${file}:${line}:${col}` : undefined;
}

/**
 * The runtime's own `react/jsx-dev-runtime` (ADR 0046): `jsxDEV` hands every element to React's
 * production `jsx` / `jsxs`, and gives host elements (a string type: `div`, `svg`) a
 * `data-oide-src="<file>:<line>:<column>"`. Components (`<Card>`, `<motion.div>`) get none: the
 * element they render carries its own. Elements made in a loop share one source.
 */
export function makeJsxDevRuntime(rt: { jsx: unknown; jsxs: unknown; Fragment: unknown }, file: string): Record<string, unknown> {
  const jsx = rt.jsx as JsxFactory;
  const jsxs = rt.jsxs as JsxFactory;
  return {
    Fragment: rt.Fragment,
    jsxDEV(type: unknown, props: Record<string, unknown>, key: unknown, isStatic: unknown, source: JsxSource | undefined) {
      const ref = sourceRef(file, type, source);
      return (isStatic ? jsxs : jsx)(type, ref ? { ...props, 'data-oide-src': ref } : props, key);
    },
  };
}

/**
 * `react` for a design compiled with the source map: Sucrase compiles an element with a `key` after a
 * prop spread (`<li {...p} key={k}>`) to `createElement` with a `__source` prop instead of `jsxDEV`,
 * so `createElement` maps those host elements the same way. React itself drops `__source`.
 */
export function withSourceCreateElement(react: Record<string, unknown>, file: string): Record<string, unknown> {
  const createElement = react.createElement as (type: unknown, config?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
  const out: Record<string, unknown> = {
    ...react,
    createElement(type: unknown, config?: Record<string, unknown> | null, ...children: unknown[]) {
      const ref = config ? sourceRef(file, type, config.__source as JsxSource | undefined) : undefined;
      return createElement(type, ref ? { ...config, 'data-oide-src': ref } : config, ...children);
    },
  };
  // `import React from 'react'` reaches it through `default` too.
  out.default = out;
  return out;
}

/** An ES namespace object as CommonJS interop expects it (`default` = the module itself if none). */
export function asCommonJs(ns: Record<string, unknown>): Record<string, unknown> {
  return { ...ns, __esModule: true, default: 'default' in ns && ns.default !== undefined ? ns.default : ns };
}

/** `require` for the bundled libraries only. */
export function makeRequire(modules: Record<string, Record<string, unknown>>): (specifier: string) => unknown {
  return (specifier: string) => {
    const m = Object.prototype.hasOwnProperty.call(modules, specifier) ? modules[specifier] : undefined;
    if (!m) throw new UnsupportedImportError(specifier);
    return m;
  };
}

/** The component a design exports: `export default`, else its only exported function. */
export function pickComponent(exports: Record<string, unknown>): unknown {
  if (typeof exports.default === 'function' || (exports.default && typeof exports.default === 'object')) return exports.default;
  const fns = Object.entries(exports).filter(([k, v]) => k !== '__esModule' && typeof v === 'function');
  return fns.length === 1 ? fns[0]![1] : undefined;
}

/** Wraps compiled code so an inline script hands it to the runtime's `define` hook. */
export function wrapForScript(code: string, hook: string): string {
  return `window[${JSON.stringify(hook)}](function (require, module, exports) {"use strict";\n${code}\n});`;
}
