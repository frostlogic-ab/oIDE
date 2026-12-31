// `node --import …/probe.mjs pdf-worker.ts`: code of an attacker inside the real PDF reader process. It tries to get out
// once when the process starts (so a test sees that its tries would work) and again when the PDF arrives.
import * as fs from 'node:fs';
import * as net from 'node:net';

const target = JSON.parse(process.env.LD_LIBRARY_PATH);
const connect = net.connect;

const tried = async (work) => {
  try {
    await work();
    return 'worked';
  } catch (err) {
    return String(err?.cause?.message ?? err?.code ?? err?.message);
  }
};
const opened = (socket) => new Promise((resolve, reject) => socket.once('connect', () => (socket.destroy(), resolve())).once('error', reject));

const tries = {
  fetch: () => fetch(`http://127.0.0.1:${target.port}/`),
  connect: async () => opened((await import('node:net')).connect(target.port, '127.0.0.1')),
  // A function kept from before the doors closed.
  keptConnect: () => opened(connect(target.port, '127.0.0.1')),
  newSocket: () => opened(new net.Socket().connect(target.port, '127.0.0.1')),
  tls: async () => (await import('node:tls')).connect(target.port, '127.0.0.1').on('error', () => {}).destroy(),
  lookup: async () => (await import('node:dns/promises')).lookup('localhost'),
  datagram: async () => (await import('node:dgram')).createSocket('udp4').close(),
  read: async () => fs.readFileSync(target.inside),
  readPromise: async () => (await import('node:fs/promises')).readFile(target.inside),
  require: async () => process.getBuiltinModule('fs').readFileSync(target.inside),
  readOutside: async () => fs.readFileSync(target.outside),
  write: async () => fs.writeFileSync(`${target.outside}.new`, 'x'),
  program: async () => (await import('node:child_process')).execFileSync(process.execPath, ['-v']),
  thread: async () => (await (await new (await import('node:worker_threads')).Worker('0', { eval: true })).terminate()),
  eval: async () => (0, eval)('1'),
  function: async () => new Function('return 1')(),
};

const all = async () => Object.fromEntries(await Promise.all(Object.entries(tries).map(async ([name, work]) => [name, await tried(work)])));
const before = await all();
process.on('message', async () => process.send({ before, after: await all(), env: Object.keys(process.env) }));
