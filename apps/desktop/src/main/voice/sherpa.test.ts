import { describe, expect, it } from 'vitest';
import { loadSherpa } from './sherpa.js';

const platform = `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;

/** What `require` does on a computer where the engine cannot load: the module lists its paths, the prebuild says why. */
const broken = (prebuild: string) => (id: string) => {
  throw new Error(id === 'sherpa-onnx-node' ? 'Could not find sherpa-onnx-node. Tried\n\n  ../build/Release/sherpa-onnx.node\n' : prebuild);
};

describe('loadSherpa', () => {
  it('says in one line why the engine does not load: a missing system library or no prebuild', () => {
    expect(() => loadSherpa(broken('libstdc++.so.6: cannot open shared object file: No such file or directory'))).toThrow(
      new Error(`The speech engine (sherpa-onnx) does not load on ${platform}: libstdc++.so.6: cannot open shared object file: No such file or directory`),
    );
    expect(() => loadSherpa(broken(`Cannot find module 'sherpa-onnx-${platform}'\nRequire stack:\n- /app/x.js`))).toThrow(
      new Error(`The speech engine (sherpa-onnx) does not load on ${platform}: Cannot find module 'sherpa-onnx-${platform}'`),
    );
  });
});
