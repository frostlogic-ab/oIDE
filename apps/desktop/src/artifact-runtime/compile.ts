import { transform } from 'sucrase';
// Sucrase's own parser (the one `transform` uses; vite.runtime.config.ts points these at its ESM build).
import { parse } from 'sucrase/dist/parser/index.js';
import { TokenType as tt } from 'sucrase/dist/parser/tokenizer/types.js';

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
 * Line and column (1-based) of every JSX element's `<` in `source`, in the order Sucrase writes their
 * `jsxDEV` source objects: an element's own comes after those of every element inside it (children
 * and attribute values), siblings in source order. Sucrase 3 only writes `lineNumber`, so the column
 * comes from its own tokenizer: a closing tag (`</x>`, `</>`) or a self-closing `/>` ends the element
 * opened last.
 */
export function jsxElementPositions(source: string): Array<{ line: number; column: number }> {
  const { tokens } = parse(source, true, true, false);
  const starts: number[] = [];
  const open: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.type === tt.jsxTagStart) {
      if (tokens[i + 1]?.type === tt.slash) {
        const s = open.pop();
        if (s !== undefined) starts.push(s);
        while (i < tokens.length && tokens[i]!.type !== tt.jsxTagEnd) i++;
      } else open.push(t.start);
    } else if (t.type === tt.jsxTagEnd && tokens[i - 1]?.type === tt.slash) {
      const s = open.pop();
      if (s !== undefined) starts.push(s);
    }
  }
  const lineStarts = [0];
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) lineStarts.push(i + 1);
  return starts.map((off) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= off) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: off - lineStarts[lo]! + 1 };
  });
}

/**
 * Adds `columnNumber` to each `jsxDEV` source object Sucrase wrote. If the elements found do not line
 * up with them one for one, on the same lines, the code is left with lines only (the map then says
 * `<file>:<line>`), never with a wrong column.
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
      let p = props;
      if (typeof type === 'string' && source && typeof source.lineNumber === 'number') {
        const col = typeof source.columnNumber === 'number' ? `:${source.columnNumber}` : '';
        p = { ...props, 'data-oide-src': `${file}:${source.lineNumber}${col}` };
      }
      return (isStatic ? jsxs : jsx)(type, p, key);
    },
  };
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
