/**
 * Clipboard writes for every frame; clipboard reads and the microphone only for oIDE's own top-level page (the
 * editor's right-click Paste reads the clipboard through `navigator.clipboard`; voice in captures the microphone
 * with `getUserMedia`, ADR 0060). The microphone means audio only: a request that also asks for the camera, a
 * screen or an unknown media type is refused. Artifact previews, extension panels and any other frame are refused,
 * and so is every other permission.
 */
export function permissionAllowed(
  permission: string,
  details: { requestingUrl?: string; isMainFrame?: boolean; mediaTypes?: readonly string[]; mediaType?: string } | undefined,
  isAppUrl: (url: string) => boolean,
): boolean {
  if (permission === 'clipboard-sanitized-write') return true;
  const appPage = !!details?.isMainFrame && !!details.requestingUrl && isAppUrl(details.requestingUrl);
  if (permission === 'clipboard-read') return appPage;
  if (permission === 'media') return appPage && audioOnly(details);
  return false;
}

/** A request (`mediaTypes`) or a check (`mediaType`) for the microphone and nothing else. */
function audioOnly(details: { mediaTypes?: readonly string[]; mediaType?: string } | undefined): boolean {
  if (details?.mediaTypes) return details.mediaTypes.length > 0 && details.mediaTypes.every((t) => t === 'audio');
  return details?.mediaType === 'audio';
}
