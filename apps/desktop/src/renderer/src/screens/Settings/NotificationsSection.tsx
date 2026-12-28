import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { PUSH_NAME_MAX, type PushDevice, type PushStatus, type PushTestResult } from '@oide/protocol';
import { Spinner, Toggle, cn } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { currentSubscription, deviceName, pushSupport, turnOffPush, turnOnPush, type PushSupport } from '../../lib/web/push';
import { H1, LoadFailed, Rd, Row, Sec, inp, outlineBtn, primaryBtn } from './ui';

/** Settings › Notifications (web mode only, ADR 0069): this device on or off, every device, and a test. */

const MISSING: Record<Exclude<PushSupport, 'ready'>, { title: string; text: ReactNode }> = {
  https: {
    title: 'Notifications need HTTPS',
    text: 'Browsers allow notifications only over HTTPS or on localhost. Open oIDE at an https:// address to turn them on. “Run oIDE on a server” in the guide says how to get one.',
  },
  'home-screen': {
    title: 'Add oIDE to the home screen first',
    text: (
      <>
        An iPhone or iPad allows notifications only to an app on its home screen:
        <ol className="list-decimal m-0 mt-1.5 pl-5 flex flex-col gap-1">
          <li>In Safari, tap Share, then Add to Home Screen.</li>
          <li>Open oIDE from its new icon and sign in.</li>
          <li>Come back to Settings › Notifications there.</li>
        </ol>
      </>
    ),
  },
  blocked: {
    title: 'Notifications are blocked for this site',
    text: 'Allow them in the browser and reload this page. On an iPhone: Settings › Notifications › oIDE. In Chrome on Android: the icon left of the address › Permissions. On a computer: the icon left of the address.',
  },
  unsupported: { title: 'This browser has no push notifications', text: 'Open oIDE in a current version of Chrome, Edge, Firefox or Safari.' },
};

const time = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { timeStyle: 'short' });

/** What the test came to, in words. */
export function testText(name: string, r: PushTestResult): { text: string; bad: boolean } {
  switch (r.outcome) {
    case 'sent':
      return { text: `Sent to ${name}. It should arrive in a few seconds.`, bad: false };
    case 'paused':
      return { text: `Not sent: notifications are paused${r.until ? ` until ${time(r.until)}` : ''}.`, bad: true };
    case 'limited':
      return { text: `Not sent: too many tests in the last hour.${r.until ? ` Try again after ${clock(r.until)}.` : ''}`, bad: true };
    case 'gone':
      return { text: `${name} no longer takes notifications, so it was removed. Turn them on again on that device.`, bad: true };
    case 'refused':
      return { text: `Not sent: the push address of ${name} is not a public HTTPS address.`, bad: true };
    case 'failed':
      return { text: 'Not sent: the push service could not be reached or refused the message. The server needs internet access.', bad: true };
  }
}

export function NotificationsSection() {
  const [support, setSupport] = useState<PushSupport>(pushSupport);
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [failed, setFailed] = useState('');
  const [name, setName] = useState(deviceName);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);

  const load = useCallback(async () => {
    setSupport(pushSupport());
    try {
      const endpoint = (await currentSubscription().catch(() => null))?.endpoint;
      setStatus(await oide.invoke('push.status', endpoint ? { endpoint } : {}));
      setFailed('');
    } catch (err) {
      setFailed(ipcErrorMessage(err));
    }
  }, []);
  useEffect(() => void load(), [load]);

  /** One action at a time; the list is read again after it, and what it says stands under the list. */
  const run = async (action: () => Promise<{ text: string; bad: boolean } | null>) => {
    setBusy(true);
    setNote(null);
    try {
      setNote(await action());
    } catch (err) {
      setNote({ text: ipcErrorMessage(err), bad: true });
    }
    await load();
    setBusy(false);
  };
  const turnOn = (publicKey: string) =>
    run(async () => {
      const device = await turnOnPush(name.trim() || deviceName(), publicKey);
      if (device) return { text: 'Notifications are on for this device. Send a test to see one.', bad: false };
      return pushSupport() === 'blocked' ? null : { text: 'The browser did not allow notifications. Press Turn on again and allow them.', bad: true };
    });
  const remove = (d: PushDevice) =>
    run(async () => {
      await oide.invoke('push.remove', { id: d.id });
      if (d.id === status?.thisDevice) await turnOffPush();
      return { text: `${d.name} gets no more notifications.`, bad: false };
    });
  const test = (d: PushDevice) => run(async () => testText(d.name, await oide.invoke('push.test', { id: d.id })));

  const setVaultAlerts = (d: PushDevice, on: boolean) =>
    run(async () => {
      await oide.invoke('push.setVaultAlerts', { id: d.id, on });
      return { text: on ? `${d.name} gets alerts about the Vault.` : `${d.name} gets no more alerts about the Vault.`, bad: false };
    });

  const here = status?.devices.find((d) => d.id === status.thisDevice);
  return (
    <>
      <H1>Notifications</H1>
      <Rd>
        Notifications from this server on your phone or computer, also while oIDE is closed: alerts about the Vault, and the test you ask for here. They pass through the push service of your browser's maker, encrypted, and never
        name an agent, a project or an entry.
      </Rd>

      <Sec>This device</Sec>
      {support !== 'ready' ? (
        <div role="note" className="mt-2.5 p-3 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45] flex flex-col gap-1">
          <span className="font-semibold text-warn">{MISSING[support].title}</span>
          <div className="text-ink-2">{MISSING[support].text}</div>
        </div>
      ) : (
        status &&
        (here ? (
          <>
            <Row title="Notifications are on" desc={`This device is ${here.name}.`}>
              {() => (
                <button type="button" className={outlineBtn} disabled={busy} onClick={() => void remove(here)}>
                  Turn off
                </button>
              )}
            </Row>
            <Row title="Vault alerts" desc="When the Vault is locked after a restart or agents wait for it, and when an agent asks for access to an entry.">
              {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} disabled={busy} checked={here.vaultAlerts} onChange={(on) => void setVaultAlerts(here, on)} />}
            </Row>
          </>
        ) : (
          <Row title="Notifications are off" desc="Name this device and turn them on. The browser asks you to allow them.">
            {() => (
              <form
                className="flex gap-2 min-w-0 phone:w-full"
                onSubmit={(e) => {
                  e.preventDefault();
                  void turnOn(status.publicKey);
                }}
              >
                <input aria-label="Name of this device" value={name} maxLength={PUSH_NAME_MAX} disabled={busy} onChange={(e) => setName(e.target.value)} className={cn(inp, 'flex-1')} />
                <button type="submit" className={cn(primaryBtn, 'h-[34px]! shrink-0')} disabled={busy}>
                  Turn on
                </button>
              </form>
            )}
          </Row>
        ))
      )}

      <Sec>Devices</Sec>
      {failed ? (
        <LoadFailed what="the devices" error={failed} onRetry={() => void load()} className="mt-2.5" />
      ) : !status ? (
        <div className="mt-2.5 flex items-center gap-2 text-ink-3 text-[12.5px]">
          <Spinner /> Loading devices…
        </div>
      ) : status.devices.length === 0 ? (
        <Rd className="mt-2.5">No device gets notifications yet.</Rd>
      ) : (
        <ul aria-label="Devices" className="list-none m-0 p-0">
          {status.devices.map((d) => (
            <li key={d.id} className="flex items-center gap-x-4 gap-y-2.5 flex-wrap py-3.5 border-b border-line-6">
              <div className="flex-1 min-w-[180px] flex flex-col gap-[3px]">
                <span className="font-semibold wrap-anywhere">
                  {d.name}
                  {d.id === status.thisDevice && <span className="font-normal text-ink-3"> (this device)</span>}
                </span>
                <Rd>
                  Turned on {time(d.createdAt)}. {d.lastSuccessAt ? `Last sent ${time(d.lastSuccessAt)}.` : 'Nothing sent yet.'}
                  {!d.vaultAlerts && ' Vault alerts are off.'}
                </Rd>
              </div>
              <div className="flex gap-2">
                <button type="button" className={outlineBtn} disabled={busy} aria-label={`Send a test to ${d.name}`} onClick={() => void test(d)}>
                  Send a test
                </button>
                <button type="button" className={outlineBtn} disabled={busy} aria-label={`Remove ${d.name}`} onClick={() => void remove(d)}>
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className={cn('m-0 mt-2.5 text-[12.5px] leading-[1.45]', note?.bad ? 'text-warn' : 'text-ink-2')}>
        {note?.text}
      </p>
      <Rd className="block mt-2.5">Everyone who uses this server sees this list, and an alert goes to every device in it that has Vault alerts on. Which changes of an agent notify you in the desktop app is under Agents.</Rd>
    </>
  );
}
