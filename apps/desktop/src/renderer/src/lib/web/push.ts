import { PUSH_NAME_MAX, PUSH_OPEN_HASH, PUSH_SCREENS, PushScreen, type PushDevice } from '@oide/protocol';
import { oide } from '../bridge';
import { openUiRequest } from '../uiOpen';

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

function openPushScreen(name: unknown): void {
  const screen = PushScreen.safeParse(name);
  if (screen.success) openUiRequest(PUSH_SCREENS[screen.data]);
}

/** A tap on a notification: the worker tells an open page which screen, or opens a new one at `/#open=<screen>`. */
export function connectPushOpens(): () => void {
  if (location.hash.startsWith(PUSH_OPEN_HASH)) {
    const name = location.hash.slice(PUSH_OPEN_HASH.length);
    // Out of the address, so a reload stays where the person went since.
    history.replaceState(history.state, '', location.pathname + location.search);
    openPushScreen(name);
  }
  const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined;
  const onMessage = (e: MessageEvent) => {
    const message = e.data as { type?: unknown; open?: unknown } | null;
    if (message?.type === 'oide-open') openPushScreen(message.open);
  };
  worker?.addEventListener('message', onMessage);
  // Messages wait until a page that uses `addEventListener` says it is ready, or has loaded.
  worker?.startMessages();
  return () => worker?.removeEventListener('message', onMessage);
}
