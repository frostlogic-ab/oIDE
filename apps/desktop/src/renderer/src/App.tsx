import { useEffect } from 'react';
import { AppFrame } from './components/frame/AppFrame';
import { BottomLines } from './components/frame/BottomLines';
import { Toasts } from './components/frame/Toasts';
import { TelemetryConsent } from './components/TelemetryConsent';
import { WhatsNew } from './components/WhatsNew';
import { NewProjectDialog } from './components/NewProjectDialog';
import { NewArtifactDialogHost } from './screens/Artifacts/NewArtifactDialogHost';
import { ResearchDialogHost } from './screens/Artifacts/Research/ResearchDialog';
import { ShortcutsOverlay } from './components/ShortcutsOverlay';
import { VaultDialogs } from './screens/Vault/VaultDialogs';
import { DivergedDialog } from './screens/SourceControl/DivergedDialog';
import { startStores } from './lib/boot';
import { useKeymapScope } from './lib/useKeymap';
import { commands } from './lib/commands';
import { usePhone } from './lib/phone';
import { useRouter } from './stores/router';
import { useUi } from './stores/ui';
import { useShortcutsOverlay } from './stores/shortcutsOverlay';
import { openNewWindow } from './lib/windows';
import { PushReload } from './components/PushReload';
import { WebDialogs } from './components/WebDialogs';
import { WebConnectionBanner } from './components/WebConnectionBanner';
import { isWebMode } from './lib/web/bridge';
import { ApprovalPillHost } from './components/orchestrator/ApprovalPill';
import { DriveBanner } from './components/orchestrator/DriveBanner';
import { VoicePillHost } from './components/orchestrator/VoicePill';
import { VoiceOutHost } from './components/orchestrator/VoiceOutPill';

export function App() {
  const phone = usePhone();
  useEffect(() => startStores(), []);

  // App-level shortcuts; screens push their own scopes on top (wall, focus, …).
  useKeymapScope('app', {
    'commandBar.open': () => useUi.getState().openCommandBar(),
    'nav.back': () => useRouter.getState().goBack(),
    'nav.forward': () => useRouter.getState().goForward(),
    'agent.nextNeedsYou': () => void commands.run('oide.nextNeedsYou'),
    'app.newWindow': () => void openNewWindow('shortcut'),
    'shortcuts.show': () => useShortcutsOverlay.getState().show('key'),
  });

  return (
    <>
      <AppFrame />
      <TelemetryConsent />
      <WhatsNew />
      <NewProjectDialog />
      <NewArtifactDialogHost />
      <ResearchDialogHost />
      <ShortcutsOverlay />
      <DivergedDialog />
      <VaultDialogs />
      {isWebMode() && <WebDialogs />}
      {isWebMode() && <PushReload />}
      <BottomLines>
        <ApprovalPillHost />
        <VoicePillHost />
        <VoiceOutHost />
        {phone && <DriveBanner />}
        {isWebMode() && <WebConnectionBanner />}
        <Toasts />
      </BottomLines>
    </>
  );
}
