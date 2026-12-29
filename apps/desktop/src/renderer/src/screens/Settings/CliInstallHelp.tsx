import { AGENT_CLI_INSTALL, AGENT_PROVIDER_LABELS, cliInstallCommand, type AgentProvider } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { trackCliInstallHelp } from '../../lib/telemetry';
import { isWebMode } from '../../lib/web/bridge';
import { toast } from '../../stores/ui';
import { copyText } from '../Focus/actions';
import { outlineBtn } from './ui';

/**
 * How to install an agent CLI that was not found, before the Check again of its status card (`CliStatusCard`) or of `CliNotReady`:
 * the vendor's own command for the operating system oIDE (in web mode, its server) runs on, and the vendor's page.
 * oIDE never runs the installer. `cliPath`: the path set in Settings, the only place detection looks while it is set.
 * `place`: the Settings section has the path field below this; elsewhere (`notice`) a Set path button beside this leads there.
 */
export function CliInstallHelp({ provider, cliPath, place = 'settings' }: { provider: AgentProvider; cliPath?: string | undefined; place?: 'settings' | 'notice' }) {
  const notice = place === 'notice';
  const label = AGENT_PROVIDER_LABELS[provider];
  const { url } = AGENT_CLI_INSTALL[provider];
  const command = cliInstallCommand(provider, oide.platform);
  const where = `${oide.platform === 'win32' ? 'PowerShell' : 'a terminal'}${isWebMode() ? ' on the computer oIDE’s server runs on' : ''}`;

  const copy = async () => {
    if (await copyText(command, 'Install command copied')) trackCliInstallHelp(provider, 'copy_command');
  };
  const openPage = () => {
    trackCliInstallHelp(provider, 'open_page');
    void oide.invoke('shell.openExternal', { url }).catch((err: unknown) => toast(`Could not open ${url}: ${ipcErrorMessage(err)}`, 'error'));
  };

  return (
    <div className="flex flex-col gap-2 my-1 text-[12.5px] text-ink-2 leading-[1.45]">
      <span>To install it, run this in {where}, then choose Check again. You do not need to restart oIDE.</span>
      <div className="flex items-center gap-2 flex-wrap">
        <code className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-md border border-line-2 bg-chrome font-mono text-[12px] text-ink select-text [overflow-wrap:anywhere]">{command}</code>
        <button type="button" aria-label={`Copy the ${label} install command`} className={outlineBtn} onClick={() => void copy()}>
          Copy
        </button>
      </div>
      <span>
        <a
          href={url}
          className="text-link hover:text-link-hover hover:underline"
          onClick={(e) => {
            e.preventDefault();
            openPage();
          }}
        >
          {label} install instructions
        </a>
        {cliPath ? (
          <>
            {' '}
            · oIDE looks only at the CLI path set {notice ? 'in Settings' : 'below'} (<span className="font-mono text-[12px] [overflow-wrap:anywhere]">{cliPath}</span>). {notice ? 'Choose Set path to change or clear it.' : 'Clear it to find a new install.'}
          </>
        ) : (
          ` · Already installed? ${notice ? 'Choose Set path.' : 'Set its path below.'}`
        )}
      </span>
    </div>
  );
}
