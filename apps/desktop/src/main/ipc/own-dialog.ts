import type { CommandName, Commands } from '@oide/protocol';
import type { z } from 'zod';
import { deleteAsks } from '../handlers/agents.js';
import { acceptAsks, saveAsks } from '../handlers/checks.js';
import { customModelAsks, settingsUpdateAsks, setupAsks } from '../handlers/settings.js';
import { openLinkAsks } from '../security/open-link.js';
import type { Services } from '../services/index.js';

/**
 * Ask once (ADR 0059 amendment 2026-12-27, wiki orchestrator.md › One question, not two): the commands that ask the person
 * in main's own native dialog, each with the test that says whether this call is certain to. The orchestrator's
 * `oide_invoke` then shows no countdown before it: the dialog is the stronger question.
 *
 * A test answers true only when the handler, run now, opens its dialog before it changes anything, and the dialog tells the
 * person the whole change. It shares its conditions with the handler, changes nothing, and may throw for a call the
 * handler refuses. Anything else (false, a throw, a command not listed) keeps the countdown, so no call ever has neither.
 *
 * Not listed, though they can open one: `custom.importSelected` (its dialog names the local commands, not the remote
 * servers imported with them) and the commands that run an extension's code (only that code knows whether it asks).
 */
type Asks<K extends CommandName> = (s: Services, input: z.output<(typeof Commands)[K]['input']>) => boolean | Promise<boolean>;

export const OWN_DIALOGS: { readonly [K in CommandName]?: Asks<K> } = {
  'agents.deletePermanently': deleteAsks,
  'autopilot.setEnabled': (s, i) => s.autopilot.setEnabledAsks(i.boardId, i.enabled),
  'checks.accept': acceptAsks,
  'checks.save': saveAsks,
  'custom.probeCommand': () => true,
  'custom.save': (s, i) => s.extensions.custom.saveAsks(i.server, i.secrets),
  'extensions.addFromGit': () => true,
  'extensions.setEnabled': (s, i) => s.extensions.setEnabledAsks(i.id, i.enabled),
  'extensions.setSetting': (s, i) => s.extensions.setSettingAsks(i.id, i.key, i.value),
  'schedules.save': (s, i) => s.schedules.saveAsks(i),
  'schedules.setEnabled': (s, i) => s.schedules.setEnabledAsks(i.id, i.enabled),
  'settings.saveCustomModel': customModelAsks,
  'settings.saveProjectSetup': setupAsks,
  'settings.update': settingsUpdateAsks,
  'shell.openLink': (_s, i) => openLinkAsks(i.url),
};

/** True when `command` with this parsed `input` is certain to ask the person in its own dialog. Never throws. */
export async function opensOwnDialog(s: Services, command: CommandName, input: unknown): Promise<boolean> {
  const asks = OWN_DIALOGS[command] as ((s: Services, input: unknown) => boolean | Promise<boolean>) | undefined;
  if (!asks) return false;
  try {
    return (await asks(s, input)) === true;
  } catch {
    return false;
  }
}
