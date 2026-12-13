import { setSampleTakeUrl } from '../videoTake';
import sampleTake from './take-sample.mp4?url';

export { createMockBridge, type MockBridgeOptions } from './mockBridge';
export * as fixtures from './fixtures';

// Every video take plays this bundled 1-second MP4 (tools/fake-claude/fixtures/video-sample.mp4) in mock mode.
setSampleTakeUrl(sampleTake);
