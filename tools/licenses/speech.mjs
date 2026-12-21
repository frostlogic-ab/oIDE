// Voice in (wiki voice-in.md, ADR 0060), for THIRD_PARTY_NOTICES.md.
//
// oIDE ships `sherpa-onnx-node` and its per-platform prebuild (listed with the runtime modules above), which carries
// ONNX Runtime's libraries. The Whisper weights are not shipped: oIDE downloads them on the person's first use of
// push-to-talk, from the pinned revisions in packages/protocol/src/voice-in.ts. All are credited here.

import { readLicenseText } from './fonts.mjs';

export const SPEECH_CREDITS = [
  {
    name: 'Whisper',
    url: 'https://github.com/openai/whisper',
    license: 'MIT',
    text: 'whisper-MIT.txt',
    what: 'Speech-to-text model weights (tiny, base, small) by OpenAI, as int8 ONNX exports by the sherpa-onnx project (`csukuangfj/sherpa-onnx-whisper-*` on Hugging Face)',
    shippedAs: 'not shipped; downloaded on first use into the user data folder',
  },
  {
    name: 'ONNX Runtime',
    url: 'https://github.com/microsoft/onnxruntime',
    license: 'MIT',
    text: 'onnxruntime-MIT.txt',
    what: 'Runs the speech model; its libraries are inside the `sherpa-onnx-<platform>` prebuild',
    shippedAs: 'runtime module (inside sherpa-onnx-node’s prebuild)',
  },
];

export function renderSpeech() {
  let md = '## On-device speech-to-text (voice in)\n\n';
  md += 'Voice in turns speech into text on the user\'s computer with `sherpa-onnx-node` (Apache-2.0, listed above), which\n';
  md += 'carries ONNX Runtime, running a Whisper model the user downloads on first use. No audio leaves the computer.\n\n';
  md += '| Work | Licence | What | Shipped as |\n| --- | --- | --- | --- |\n';
  for (const c of SPEECH_CREDITS) md += `| [${c.name}](${c.url}) | ${c.license} | ${c.what} | ${c.shippedAs} |\n`;
  for (const c of SPEECH_CREDITS) md += `\n### ${c.name}: ${c.license}\n\n` + '```text\n' + readLicenseText(c.text) + '\n```\n';
  return md;
}
