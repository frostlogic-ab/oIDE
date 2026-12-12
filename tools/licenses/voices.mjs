// The voice-over of oIDE's video export (wiki video-voices.md), for THIRD_PARTY_NOTICES.md.
//
// oIDE ships the voice samples of the voice picker (apps/desktop/src/renderer/src/assets/voice-samples/*.ogg), audio
// rendered by the Kokoro-82M model through kokoro-js (`pnpm voice-samples`). Neither the model nor kokoro-js ships
// with oIDE: the video agent installs kokoro-js from npm in its own scratch folder, and the model downloads from
// Hugging Face there. Both are credited here all the same.

import { readLicenseText } from './fonts.mjs';

export const VOICE_CREDITS = [
  {
    name: 'Kokoro-82M',
    url: 'https://huggingface.co/hexgrad/Kokoro-82M',
    license: 'Apache-2.0',
    what: 'Text-to-speech model weights (ONNX export `onnx-community/Kokoro-82M-v1.0-ONNX`) and voices by hexgrad',
    shippedAs: 'the bundled voice samples are its output; the video agent downloads the weights itself',
  },
  {
    name: 'kokoro-js',
    url: 'https://github.com/hexgrad/kokoro',
    license: 'Apache-2.0',
    what: 'Runs Kokoro in Node.js through ONNX Runtime (version 1.2.1 made the samples)',
    shippedAs: 'not shipped; the video agent installs it from npm',
  },
];

export function renderVoices() {
  const text = readLicenseText('kokoro-Apache-2.0.txt');
  let md = '## Voice samples and the video voice-over\n\n';
  md += 'The voice picker of the video export plays bundled samples (`assets/voice-samples/*.ogg`) spoken by the\n';
  md += 'Kokoro-82M model. The voice-over itself is spoken on the user\'s computer by the video agent, which installs\n';
  md += '`kokoro-js` and downloads the model in its own scratch folder; oIDE never loads the model.\n\n';
  md += '| Work | Licence | What | Shipped as |\n| --- | --- | --- | --- |\n';
  for (const c of VOICE_CREDITS) md += `| [${c.name}](${c.url}) | ${c.license} | ${c.what} | ${c.shippedAs} |\n`;
  md += `\n### Licence text: Apache-2.0\n\nApplies to: ${VOICE_CREDITS.map((c) => c.name).join(', ')}.\n\n`;
  md += '```text\n' + text + '\n```\n';
  return md;
}
