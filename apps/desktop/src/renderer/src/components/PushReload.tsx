import { Button, Dialog } from '@oide/ui';
import { usePushReload } from '../lib/web/push';

/**
 * A tap on a notification came to a page the server no longer knows, most often because oIDE restarted since. A reload
 * leads to what was tapped, as the address has it by now; Not now leaves it there for the next reload.
 */
export function PushReload() {
  const open = usePushReload((s) => s.screen !== null);
  const close = () => usePushReload.setState({ screen: null });
  return (
    <Dialog
      open={open}
      onClose={close}
      width={400}
      title="Reload to open this"
      description="oIDE restarted, or signed this page out, since it was opened. Reload the page to go on to what the notification is about. Text here that is not saved or sent is lost."
      footer={
        <>
          <Button size={32} onClick={close}>
            Not now
          </Button>
          <Button size={32} variant="primary" onClick={() => location.reload()}>
            Reload
          </Button>
        </>
      }
    />
  );
}
