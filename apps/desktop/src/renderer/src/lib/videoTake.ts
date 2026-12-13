import { videoTakeUrl } from '@oide/protocol';
import { isWebMode } from './web/bridge';

/**
 * The `oide-video:` URL of take `n` of video export agent `agentId`, for a `<video>` in the app window, or undefined
 * where no take can play: the dev mock bridge (no preload, no main) and web mode (no `oide-video:` scheme; Export
 * video… answers `unavailable` there). Never build the URL by hand.
 */
export function takeVideoUrl(agentId: string, n: number): string | undefined {
  const desktop = typeof window !== 'undefined' && !!window.oide && !isWebMode();
  return videoTakeUrl(agentId, n, { available: desktop });
}
