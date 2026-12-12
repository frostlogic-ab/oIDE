// Makes fixtures/video-sample.mp4, the tiny real MP4 the video-export scenario hands to oIDE as its render
// (docs/wiki/pages/testing.md). Run once with Electron, which records a canvas with Chromium's own MediaRecorder
// (H.264 in MP4, no ffmpeg needed):  pnpm exec electron tools/fake-claude/make-video-sample.mjs
// It plays about one second of a 96×160 (9:16) frame sliding from blue to green. The file is checked in;
// tests never run this script.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'video-sample.mp4');

const RECORD = `(async () => {
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 160;
  const g = c.getContext('2d');
  const type = 'video/mp4;codecs=avc1.42E01E';
  if (!MediaRecorder.isTypeSupported(type)) throw new Error('MediaRecorder cannot record ' + type);
  const rec = new MediaRecorder(c.captureStream(15), { mimeType: type, videoBitsPerSecond: 40000 });
  const chunks = [];
  rec.ondataavailable = (e) => chunks.push(e.data);
  const done = new Promise((r) => (rec.onstop = r));
  rec.start();
  const t0 = performance.now();
  await new Promise((r) => {
    const draw = () => {
      const t = Math.min(1, (performance.now() - t0) / 1000);
      g.fillStyle = '#7AA2F7';
      g.fillRect(0, 0, 96, 160);
      g.fillStyle = '#7FC8A9';
      g.fillRect(0, 160 - 160 * t, 96, 160 * t);
      if (t < 1) requestAnimationFrame(draw);
      else r();
    };
    draw();
  });
  rec.stop();
  await done;
  const buf = new Uint8Array(await new Blob(chunks).arrayBuffer());
  return Array.from(buf);
})()`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 200, height: 200, webPreferences: { backgroundThrottling: false } });
  await win.loadURL('data:text/html,<!doctype html><title>sample</title>');
  try {
    const bytes = Buffer.from(await win.webContents.executeJavaScript(RECORD, true));
    if (bytes.subarray(4, 8).toString('latin1') !== 'ftyp') throw new Error('not an MP4 (no ftyp box first)');
    writeFileSync(OUT, bytes);
    process.stdout.write(`wrote ${OUT} (${bytes.length} bytes)\n`);
  } catch (err) {
    process.stderr.write(`${err?.stack ?? err}\n`);
    process.exitCode = 1;
  }
  app.quit();
});
