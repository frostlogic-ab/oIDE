import { Module, syncBuiltinESMExports } from 'node:module';
import { Socket as UdpSocket } from 'node:dgram';
import { Server, Socket } from 'node:net';

/**
 * Closes files, network and other programs for the rest of this process (pdf-worker.ts, ADR 0072), once the parser is
 * loaded. A PDF cannot bring code of its own: the parser is JavaScript, runs no script of the file, and the process starts
 * with `--disallow-code-generation-from-strings`. This is the wall behind that, and it holds in Electron too, whose utility
 * process ignores Node's `--permission`. The channel to main stays open: it uses none of these.
 */

const MODULES = [
  'fs',
  'fs/promises',
  'net',
  'tls',
  'http',
  'https',
  'http2',
  'dgram',
  'dns',
  'dns/promises',
  'child_process',
  'cluster',
  'worker_threads',
  'inspector',
  'inspector/promises',
  'vm',
  'v8',
  'repl',
  'wasi',
  'sqlite',
];
const GLOBALS = ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'require'];
const PROCESS = ['getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', 'kill', 'chdir'];

function closed(): never {
  throw new Error('Closed in the PDF reader process.');
}

function close(target: object, name: string): void {
  Object.defineProperty(target, name, { value: closed, configurable: false, writable: false });
}

/** Every function and class `target` has. */
function closeAll(target: object): void {
  for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(target))) {
    if (!d.configurable || !(d.get || typeof d.value === 'function')) continue;
    close(target, name);
  }
}

export function lockDown(): void {
  // All loaded before the first is closed: some are built on others. A version of Node may lack one.
  const modules = MODULES.map((name) => process.getBuiltinModule(name) as object | undefined);
  // Node's own code (fetch, for one) may hold on to a class: the way out is closed there too.
  for (const name of ['connect', 'bind', 'send', 'addMembership']) close(UdpSocket.prototype, name);
  close(Socket.prototype, 'connect');
  close(Server.prototype, 'listen');
  for (const module of modules) if (module) closeAll(module);
  for (const name of ['_load', 'createRequire']) close(Module, name);
  close(Module.prototype, 'require');
  // `import { readFile } from 'node:fs'` sees the closed ones too.
  syncBuiltinESMExports();
  for (const name of GLOBALS) close(globalThis, name);
  for (const name of PROCESS) close(process, name);
  for (const name of Object.keys(process.env)) delete process.env[name];
}
