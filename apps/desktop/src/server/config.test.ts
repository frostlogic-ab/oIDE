import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWebConfig } from './config.js';

let dir: string;
let serverDir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'oide-config-test-')));
  serverDir = join(dir, 'out', 'server');
  mkdirSync(serverDir, { recursive: true });
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), '');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const read = (env: Record<string, string | undefined> = {}) => readWebConfig(env, serverDir);

describe('readWebConfig', () => {
  it('has loopback defaults', () => {
    const c = read();
    expect(c.host).toBe('127.0.0.1');
    expect(c.port).toBe(8317);
    expect(c.allowedHosts).toEqual(['localhost:8317', '127.0.0.1:8317', '[::1]:8317']);
    expect(c.userDataDir).toBe(join(homedir(), '.oide-web'));
    expect(c.browseRoot).toBe(parse(homedir()).root);
    expect(c.startPath).toBe(resolve(homedir()));
    expect(c.cliPath).toBeUndefined();
    expect(c.logLevel).toBeUndefined();
  });

  it('reads OIDE_E2E_STT only when it runs from the source checkout on loopback (the e2e), never in the Docker image', () => {
    const env = { OIDE_E2E_STT: 'Open the board.' };
    expect(read(env).scriptedStt).toBe('Open the board.');
    expect(read().scriptedStt).toBeUndefined();
    expect(read({ ...env, OIDE_WEB_HOST: '0.0.0.0' }).scriptedStt).toBeUndefined();
    rmSync(join(dir, 'pnpm-workspace.yaml'));
    expect(read(env).scriptedStt).toBeUndefined();
  });

  it('reads OIDE_E2E_SETUP (a step of setup) under the same limits', () => {
    const env = { OIDE_E2E_SETUP: 'voice' };
    expect(read(env).openSetup).toBe('voice');
    for (const bad of ['', 'finish', '1', 'left']) expect(read({ OIDE_E2E_SETUP: bad }).openSetup).toBeUndefined();
    expect([read({ OIDE_E2E_SETUP: 'left' }).setupLeft, read(env).setupLeft]).toEqual([true, undefined]);
    expect(read({ OIDE_E2E_SETUP: 'left', OIDE_WEB_HOST: '0.0.0.0' }).setupLeft).toBeUndefined();
    expect(read({ ...env, OIDE_WEB_HOST: '0.0.0.0' }).openSetup).toBeUndefined();
    rmSync(join(dir, 'pnpm-workspace.yaml'));
    expect(read(env).openSetup).toBeUndefined();
    expect(read({ OIDE_E2E_SETUP: 'left' }).setupLeft).toBeUndefined();
  });

  it('reads OIDE_E2E_CPU_LOAD (0..1) under the same limits', () => {
    const env = { OIDE_E2E_CPU_LOAD: '0' };
    expect(read(env).cpuLoad).toBe(0);
    expect(read().cpuLoad).toBeUndefined();
    for (const bad of ['', 'busy', '-1', '2']) expect(read({ OIDE_E2E_CPU_LOAD: bad }).cpuLoad).toBeUndefined();
    expect(read({ ...env, OIDE_WEB_HOST: '0.0.0.0' }).cpuLoad).toBeUndefined();
    rmSync(join(dir, 'pnpm-workspace.yaml'));
    expect(read(env).cpuLoad).toBeUndefined();
  });

  it('derives the build and repo paths from the server folder', () => {
    const c = read();
    expect(c.rendererDir).toBe(join(dir, 'out', 'renderer'));
    expect(c.runtimeFile).toBe(join(dir, 'out', 'artifact-runtime', 'react-runtime.js'));
    expect(c.hostEntry).toBe(join(serverDir, 'host-process.js'));
    expect(c.watcherEntry).toBe(join(serverDir, 'watch-worker.js'));
    expect(c.pdfEntry).toBe(join(serverDir, 'pdf-worker.js'));
    expect([c.sttEntry, c.ttsEntry]).toEqual([join(serverDir, 'stt-worker.js'), join(serverDir, 'tts-worker.js')]);
    expect(c.extensionsDir).toBe(join(dir, 'extensions'));
    expect(c.bundledIndexPath).toBe(join(dir, 'tools', 'marketplace-index', 'bundled', 'index.json'));
    expect(c.languageServerDirs).toEqual([join(dir, 'node_modules')]);
  });

  it('honours OIDE_WEB_APP_ROOT, OIDE_USER_DATA, OIDE_CLAUDE_PATH, OIDE_AGY_PATH, OIDE_CODEX_PATH, OIDE_LOG_LEVEL and OIDE_WEB_LANGUAGE_SERVERS', () => {
    const app = join(dir, 'app');
    const c = read({
      OIDE_WEB_APP_ROOT: app,
      OIDE_USER_DATA: join(dir, 'data'),
      OIDE_CLAUDE_PATH: '/usr/bin/claude',
      OIDE_AGY_PATH: '/usr/bin/agy',
      OIDE_CODEX_PATH: '/usr/bin/codex',
      OIDE_LOG_LEVEL: 'debug',
      OIDE_WEB_LANGUAGE_SERVERS: [join(dir, 'ls1'), join(dir, 'ls2')].join(process.platform === 'win32' ? ';' : ':'),
    });
    expect(c.extensionsDir).toBe(join(app, 'extensions'));
    expect(c.userDataDir).toBe(join(dir, 'data'));
    expect(c.cliPath).toBe('/usr/bin/claude');
    expect([c.agyPath, c.codexPath]).toEqual(['/usr/bin/agy', '/usr/bin/codex']);
    expect(c.logLevel).toBe('debug');
    expect(c.languageServerDirs).toEqual([join(dir, 'ls1'), join(dir, 'ls2')]);
  });

  it('reads the export renderer: OIDE_WEB_CHROMIUM (a path that exists, or off) and OIDE_WEB_CHROMIUM_SANDBOX', () => {
    const chrome = join(dir, 'chrome');
    writeFileSync(chrome, '');
    expect(read({ OIDE_WEB_CHROMIUM: chrome }).chromiumPath).toBe(chrome);
    expect(read({ OIDE_WEB_CHROMIUM: 'off' }).chromiumPath).toBeUndefined();
    expect(() => read({ OIDE_WEB_CHROMIUM: join(dir, 'missing') })).toThrow(/OIDE_WEB_CHROMIUM/);
    expect(read({ OIDE_WEB_CHROMIUM: 'off' }).chromiumNoSandbox).toBe(false);
    expect(read({ OIDE_WEB_CHROMIUM: 'off', OIDE_WEB_CHROMIUM_SANDBOX: 'off' }).chromiumNoSandbox).toBe(true);
  });

  it('listens on all interfaces without a Host allow-list when OIDE_WEB_HOST is 0.0.0.0', () => {
    const c = read({ OIDE_WEB_HOST: '0.0.0.0' });
    expect(c.host).toBe('0.0.0.0');
    expect(c.allowedHosts).toBeNull();
  });

  it('uses the loopback allow-list with the configured port', () => {
    expect(read({ OIDE_WEB_PORT: '9000' }).allowedHosts).toEqual(['localhost:9000', '127.0.0.1:9000', '[::1]:9000']);
    expect(read({ OIDE_WEB_HOST: 'localhost', OIDE_WEB_PORT: '9000' }).port).toBe(9000);
  });

  it('parses OIDE_WEB_ALLOWED_HOSTS: trimmed, lower-case, empty entries dropped', () => {
    const c = read({ OIDE_WEB_ALLOWED_HOSTS: ' OIDE.Example.com:8443, ,Localhost:8317 ,' });
    expect(c.allowedHosts).toEqual(['oide.example.com:8443', 'localhost:8317']);
    expect(read({ OIDE_WEB_HOST: '0.0.0.0', OIDE_WEB_ALLOWED_HOSTS: 'a.example' }).allowedHosts).toEqual(['a.example']);
  });

  it('treats an empty OIDE_WEB_ALLOWED_HOSTS as unset', () => {
    expect(read({ OIDE_WEB_ALLOWED_HOSTS: '' }).allowedHosts).toHaveLength(3);
    expect(read({ OIDE_WEB_ALLOWED_HOSTS: ' , ', OIDE_WEB_HOST: '0.0.0.0' }).allowedHosts).toBeNull();
  });

  it('throws on a bad port', () => {
    for (const bad of ['abc', '0', '65536', '-1', '80.5', 'NaN']) {
      expect(() => read({ OIDE_WEB_PORT: bad }), bad).toThrow('OIDE_WEB_PORT');
    }
  });

  it('keeps a start path inside the browse root', () => {
    const browseRoot = join(dir, 'root');
    const inside = join(browseRoot, 'projects');
    expect(read({ OIDE_WEB_BROWSE_ROOT: browseRoot, OIDE_WEB_START_PATH: inside }).startPath).toBe(inside);
    expect(read({ OIDE_WEB_BROWSE_ROOT: browseRoot, OIDE_WEB_START_PATH: browseRoot }).startPath).toBe(browseRoot);
  });

  it('falls back to the browse root when the start path is outside it (or relative)', () => {
    const browseRoot = join(dir, 'root');
    expect(read({ OIDE_WEB_BROWSE_ROOT: browseRoot, OIDE_WEB_START_PATH: join(dir, 'other') }).startPath).toBe(browseRoot);
    expect(read({ OIDE_WEB_BROWSE_ROOT: browseRoot, OIDE_WEB_START_PATH: `${browseRoot}-sibling` }).startPath).toBe(browseRoot);
    expect(read({ OIDE_WEB_BROWSE_ROOT: browseRoot, OIDE_WEB_START_PATH: 'relative/dir' }).startPath).toBe(browseRoot);
    // The default start (the home folder) is outside a custom root too.
    expect(read({ OIDE_WEB_BROWSE_ROOT: browseRoot }).startPath).toBe(browseRoot);
  });
});
