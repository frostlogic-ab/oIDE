import { create } from 'zustand';
import { PUSH_NAME_MAX, PUSH_OPEN_HASH, PUSH_SCREENS, PushScreen, waitsOnVault, type AgentSummary, type PushDevice, type PushTag } from '@oide/protocol';
import { conversationArtifact, useAgents } from '../../stores/agents';
import { openVaultDialog, readVaultStatus, useVault } from '../../stores/vault';
import { ipcErrorCode, oide } from '../bridge';
import { openUiRequest } from '../uiOpen';
import { onWebResumed } from './bridge';

/**
 * Notifications of the web server on this device (web mode only, ADR 0069): what the browser needs before it allows them,
 * turning them on and off, and the screen a tap on one opens. The service worker (server/push-worker.js) is registered
 * when a person turns them on, and never before.
 */

const WORKER = '/push-worker.js';

/**
 * What stands between this browser and notifications, or `ready`. `https`: the page is not on HTTPS or localhost.
 * `home-screen`: an iPhone or iPad allows them only to an app on its home screen. `blocked`: refused for this site.
 */
export type PushSupport = 'ready' | 'https' | 'home-screen' | 'unsupported' | 'blocked';

/** An iPhone or iPad. An iPad says it is a Mac, but no Mac has a touch screen. */
export function isIos(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): boolean {
  return /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
}

export function pushSupport(): PushSupport {
  if (!window.isSecureContext) return 'https';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return isIos() && !window.matchMedia('(display-mode: standalone)').matches ? 'home-screen' : 'unsupported';
  return Notification.permission === 'denied' ? 'blocked' : 'ready';
}

/** "Safari on iPhone", "Chrome on Android": a first name for this device, which the person can change. */
export function deviceName(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): string {
  const ua = nav.userAgent;
  const system = /iPad/.test(ua) || (isIos(nav) && !/iPhone|iPod/.test(ua)) ? 'iPad' : isIos(nav) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : 'Linux';
  const browser = /Edg/.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : 'Safari';
  return `${browser} on ${system}`.slice(0, PUSH_NAME_MAX);
}

const bytes = (base64Url: string) => Uint8Array.from(atob(base64Url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sameBytes = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);

/** This browser's subscription, when it has one. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = pushSupport() === 'ready' ? await navigator.serviceWorker.getRegistration() : undefined;
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/**
 * Turn notifications on here: the browser asks the person, then the server gets the address and keys. Call it right from
 * the press: an iPhone asks only then. Resolves null when the person closed the browser's question or refused.
 */
export async function turnOnPush(name: string, publicKey: string): Promise<PushDevice | null> {
  if ((await Notification.requestPermission()) !== 'granted') return null;
  await navigator.serviceWorker.register(WORKER);
  const { pushManager } = await navigator.serviceWorker.ready;
  const key = bytes(publicKey);
  let subscription = await pushManager.getSubscription();
  // Made for another key (the server's profile was replaced): the browser refuses a second one beside it.
  if (subscription && !sameBytes(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys } = subscription.toJSON();
  try {
    return await oide.invoke('push.subscribe', { name, subscription: { endpoint: endpoint ?? '', keys: { p256dh: keys?.p256dh ?? '', auth: keys?.auth ?? '' } } });
  } catch (err) {
    await subscription.unsubscribe().catch(() => undefined);
    throw err;
  }
}

/** Forget this browser's subscription and the worker, after the server removed the device. */
export async function turnOffPush(): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration();
  await (await registration?.pushManager.getSubscription())?.unsubscribe();
  await registration?.unregister();
}

/** A tap whose page can no longer ask the server anything: the screen it was for, until the person reloads (components/PushReload.tsx). */
export const usePushReload = create<{ screen: PushScreen | null }>()(() => ({ screen: null }));

/** Waits between tries while the server does not answer; the last one repeats. */
const RETRY_MS = [500, 1_000, 2_000, 5_000];
/** Only the newest tap counts. */
let taps = 0;

/**
 * What main says now, never what this page still knows: a page that slept in the background has an old state, and a phone
 * that just woke up often no network yet, so this waits for an answer. `gone`: the server restarted since this page was
 * loaded, or a proxy wants the password again, and only a reload helps. Undefined: there was a newer tap.
 */
async function ask<T>(read: () => Promise<T>, tap: number): Promise<{ answer: T } | 'gone' | undefined> {
  for (let i = 0; tap === taps; i++) {
    try {
      const answer = await read();
      return tap === taps ? { answer } : undefined;
    } catch (err) {
      if (ipcErrorCode(err) === 'forbidden') return tap === taps ? 'gone' : undefined;
      await new Promise((r) => setTimeout(r, RETRY_MS[Math.min(i, RETRY_MS.length - 1)]));
    }
  }
  return undefined;
}

const isAsking = (a: AgentSummary): boolean => waitsOnVault(a) && a.vaultWait?.requestId !== undefined;

/** The page is not reloaded by itself, as text in it would be lost: the person is asked, and whichever way they reload, it leads to the screen. */
function offerReload(screen: PushScreen): void {
  history.replaceState(history.state, '', `${location.pathname}${location.search}${PUSH_OPEN_HASH}${screen}`);
  usePushReload.setState({ screen });
}

async function openPushScreen(name: unknown): Promise<void> {
  const screen = PushScreen.safeParse(name);
  if (!screen.success) return;
  const tap = ++taps;
  const request = PUSH_SCREENS[screen.data];
  if (request.to === 'vault-unlock') {
    const status = await ask(readVaultStatus, tap);
    if (!status) return;
    if (status === 'gone') return offerReload(screen.data);
    if (status.answer.state === 'locked') return openVaultDialog('unlock');
  } else if (request.to === 'vault-request') {
    const agents = await ask(() => oide.invoke('agents.list', undefined), tap);
    if (!agents) return;
    if (agents === 'gone') return offerReload(screen.data);
    // The one that asked last is what the newest notification is about.
    const agent = agents.answer.filter((a) => !a.archived && isAsking(a)).sort((x, y) => y.vaultWait!.since - x.vaultWait!.since)[0];
    if (agent) {
      // This page may not have heard of it, or of its request.
      useAgents.getState().applySummary(agent);
      const artifactId = conversationArtifact(agent);
      return openUiRequest({ to: 'agent', agentId: agent.id, ...(artifactId ? { artifactId } : {}) });
    }
  } else return openUiRequest(request);
  // Unlocked or answered meanwhile.
  openUiRequest({ to: 'screen', screen: 'vault' });
}

/**
 * Takes alerts about the Vault off this device once what they say is over. The server does that too, but not on an iPhone,
 * where only an open oIDE can.
 */
export function connectPushAlerts(): () => void {
  let last = '';
  const tidy = () => {
    const { status } = useVault.getState();
    const { loaded, byId } = useAgents.getState();
    const over: PushTag[] = [];
    if (status && status.state !== 'locked') over.push('vault-locked');
    if (loaded && !Object.values(byId).some(isAsking)) over.push('vault-request');
    if (over.join() === last) return;
    last = over.join();
    void closeAlerts(over).catch(() => undefined);
  };
  const offs = [
    useVault.subscribe(tidy),
    useAgents.subscribe((s, prev) => {
      if (s.byId !== prev.byId || s.loaded !== prev.loaded) tidy();
    }),
    // What came while the page slept may be over by now. Without an answer from main nothing is: what this page knows is old.
    onWebResumed(() => {
      void Promise.all([readVaultStatus(), oide.invoke('agents.list', undefined).then(() => useAgents.getState().load())]).then(
        () => {
          last = '';
          tidy();
        },
        () => undefined,
      );
    }),
  ];
  return () => offs.forEach((off) => off());
}

async function closeAlerts(tags: PushTag[]): Promise<void> {
  if (!tags.length || !('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  for (const n of (await registration?.getNotifications()) ?? []) if ((tags as string[]).includes(n.tag)) n.close();
}

/** A tap on a notification: the worker tells an open page which screen, or opens a new one at `/#open=<screen>`. */
export function connectPushOpens(): () => void {
  if (location.hash.startsWith(PUSH_OPEN_HASH)) {
    const name = location.hash.slice(PUSH_OPEN_HASH.length);
    // Out of the address, so a reload stays where the person went since.
    history.replaceState(history.state, '', location.pathname + location.search);
    void openPushScreen(name);
  }
  const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined;
  const onMessage = (e: MessageEvent) => {
    const message = e.data as { type?: unknown; open?: unknown } | null;
    if (message?.type === 'oide-open') void openPushScreen(message.open);
  };
  worker?.addEventListener('message', onMessage);
  // Messages wait until a page that uses `addEventListener` says it is ready, or has loaded.
  worker?.startMessages();
  return () => worker?.removeEventListener('message', onMessage);
}
