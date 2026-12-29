import { toast } from '../stores/ui';
import { ipcErrorMessage, oide } from './bridge';

const GIT_DOWNLOAD_URL = 'https://git-scm.com/downloads';

/** Opens git's download page in the system browser: New project and setup, when git is not installed. */
export function openGitDownload(): void {
  void oide.invoke('shell.openExternal', { url: GIT_DOWNLOAD_URL }).catch((err: unknown) => toast(`Could not open ${GIT_DOWNLOAD_URL}: ${ipcErrorMessage(err)}`, 'error'));
}
