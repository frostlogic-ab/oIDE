// pnpm install hook (runs before resolution; see ADR 0023).
//
// The root devDependency `typescript` is TypeScript 7, the native compiler: its package ships only
// the `tsc` binary, with no JavaScript compiler API and no tsserver. Two kinds of tools still load
// the JavaScript TypeScript, and with node-linker=hoisted both would otherwise resolve the root
// TypeScript 7 and fail:
//
// - typescript-eslint imports the compiler API through a `typescript` peer dependency (it refuses
//   to load on TS 7). Each of its packages gets TypeScript 6 through `@typescript/typescript6`, the
//   compatibility package Microsoft publishes for this ("Running side-by-side with TypeScript 6.0"
//   in the TypeScript 7.0 release notes).
// - typescript-language-server, shipped by @oide/language-servers, runs the tsserver.js next to the
//   `typescript` it resolves from its own folder. It gets its own TypeScript 5.9.
//
// It also leaves out a native library that a dependency only needs for drawing (see readPackage).
//
// Drop the typescript-eslint part once typescript-eslint supports TypeScript 7 (typescript-eslint
// issue 10940).

/**
 * The TypeScript 6 compiler API, for tools that import `typescript`. The package pulls in
 * `typescript@^6`; typescript-eslint 8.74 supports up to 6.0.x (a 6.1 would only warn).
 */
const TS_API = 'npm:@typescript/typescript6@^6.0.2';
/**
 * The TypeScript whose tsserver oIDE's bundled typescript-language-server runs: the range
 * @oide/language-servers declares (and stage.mjs ships), so the version lives in one place.
 */
const TS_SERVER = require('./packages/language-servers/package.json').dependencies.typescript;

/** typescript-eslint's packages, and ts-api-utils which they use, take `typescript` as a peer. */
function needsTsApi(name) {
  return name === 'typescript-eslint' || name.startsWith('@typescript-eslint/') || name === 'ts-api-utils';
}

function readPackage(pkg) {
  if (needsTsApi(pkg.name) && pkg.peerDependencies && pkg.peerDependencies.typescript) {
    delete pkg.peerDependencies.typescript;
    if (pkg.peerDependenciesMeta) delete pkg.peerDependenciesMeta.typescript;
    pkg.dependencies = { ...pkg.dependencies, typescript: TS_API };
  }
  // pdf.js reads text only here (web_read, ADR 0072), and never draws: without its canvas, a native library of 35 MB per CPU.
  if (pkg.name === 'pdfjs-dist') delete pkg.optionalDependencies;
  if (pkg.name === 'typescript-language-server') {
    pkg.dependencies = { ...pkg.dependencies, typescript: TS_SERVER };
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };
