import { randomBytes, createECDH } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, phoneShot } from './phone';
import { askAs, makeEntries, PASSPHRASE, saidBy, SHORT_WAIT_ENV } from './vault-ask';
import { asking, invoker, makeRepo } from './vault-setup';
import { launchWebApp, PHONE, type LaunchedWebApp } from './web-app';

/**
 * Settings › Notifications on a phone (wiki web-mode.md › Notifications): turned on, tested, removed, and what it says when
 * something is missing. The service worker is the real one. The browser's own subscription is a stand-in, as a real one
 * needs the push service of the browser's maker; its address (`.invalid`) exists nowhere, so the server reaches nothing.
 * Last, where a tap on each alert about the Vault leads.
 */

const AREA = 'push';
/** A name for this computer that is not localhost, so its plain HTTP page gets no notifications. */
const PLAIN_HOST = 'oide-server.test';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

let ctx: LaunchedWebApp;
let project: { dir: string; repo: string };

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.beforeAll(async () => {
  project = makeRepo();
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: project.repo, OIDE_WEB_START_PATH: project.repo, ...SHORT_WAIT_ENV }, { phone: true, hosts: [PLAIN_HOST], browserArgs: [`--host-resolver-rules=MAP ${PLAIN_HOST} 127.0.0.1`] });
});
test.afterAll(async () => {
  await ctx?.close();
  await rm(project.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const main = (page: Page) => page.getByRole('main');
const devices = (page: Page) => main(page).getByRole('list', { name: 'Devices' }).getByRole('listitem');
const note = (page: Page) => main(page).getByRole('note');

/** The browser's subscription, kept over a reload as the browser does. */
async function standIn(context: BrowserContext): Promise<void> {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  await context.addInitScript(
    (made) => {
      const KEY = 'e2e-push';
      const subscription = (applicationServerKey: ArrayBuffer) => ({
        endpoint: made.endpoint,
        options: { userVisibleOnly: true, applicationServerKey },
        toJSON: () => made,
        unsubscribe: async () => (localStorage.removeItem(KEY), true),
      });
      const stored = () => {
        const key = localStorage.getItem(KEY);
        return key ? subscription(new Uint8Array(JSON.parse(key) as number[]).buffer) : null;
      };
      PushManager.prototype.getSubscription = async () => stored() as unknown as PushSubscription;
      PushManager.prototype.subscribe = async (o) => {
        localStorage.setItem(KEY, JSON.stringify([...(o!.applicationServerKey as Uint8Array)]));
        return stored() as unknown as PushSubscription;
      };
    },
    { endpoint: `https://push.invalid/${randomBytes(8).toString('hex')}`, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') } },
  );
}

/** A page in a browser of its own (nothing granted, nothing stored). */
async function visit(url: string, o: { permission?: 'granted' | 'denied'; userAgent?: string; init?: (c: BrowserContext) => Promise<unknown> } = {}): Promise<Page> {
  const browser = ctx.page.context().browser()!;
  const context = await browser.newContext({ ...PHONE, ...(o.userAgent ? { userAgent: o.userAgent } : {}) });
  await o.init?.(context);
  const page = await context.newPage();
  if (o.permission) {
    const cdp = await context.newCDPSession(page);
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    await cdp.send('Browser.setPermission', { permission: { name: 'notifications' }, setting: o.permission, origin: new URL(url).origin, browserContextId: targetInfo.browserContextId });
  }
  await page.goto(url);
  return page;
}

async function openNotifications(page: Page): Promise<void> {
  await goToScreen(page, 'Settings');
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Notifications', exact: true }).tap();
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications', exact: true })).toBeInViewport({ ratio: 1 });
}

test('turned on, the device is in the list; a test, a reload, a tap on a notification, and removed', async () => {
  const page = await visit(ctx.url, { permission: 'granted', init: standIn });
  const workers = () => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => new URL((r.active ?? r.waiting ?? r.installing)!.scriptURL).pathname));
  await openNotifications(page);
  await expect(main(page)).toContainText('No device gets notifications yet.');
  expect(await workers(), 'no worker before a person turns it on').toEqual([]);
  await expectFieldText(main(page));
  await expectInReach(page);
  await phoneShot(page, AREA, 'off');

  const name = main(page).getByRole('textbox', { name: 'Name of this device' });
  await expect(name).toHaveValue(/ on /);
  await name.fill('My phone');
  const turnOn = main(page).getByRole('button', { name: 'Turn on', exact: true });
  await expectFingerSize(turnOn);
  await turnOn.tap();
  await expect(main(page).getByText('Notifications are on', { exact: true })).toBeVisible();
  await expect(devices(page)).toHaveCount(1);
  await expect(devices(page)).toContainText('My phone (this device)');
  await expect(devices(page)).toContainText('Nothing sent yet.');
  expect(await workers()).toEqual(['/push-worker.js']);
  const alerts = main(page).getByRole('switch', { name: 'Vault alerts' });
  await expect(alerts).toBeChecked();
  await expectFingerSize(alerts);
  await expectInReach(page);
  await phoneShot(page, AREA, 'on');

  await alerts.tap();
  await expect(devices(page)).toContainText('Vault alerts are off.');
  await expect(alerts).not.toBeChecked();
  await alerts.tap();
  await expect(alerts).toBeChecked();

  // The address exists nowhere: the server says that it could not send.
  const testButton = main(page).getByRole('button', { name: 'Send a test to My phone' });
  await expectFingerSize(testButton);
  await testButton.tap();
  await expect(main(page).getByRole('status')).toContainText('Not sent: the push service could not be reached', { timeout: 20_000 });
  await phoneShot(page, AREA, 'test-failed');

  // A push the browser hands to the real worker shows a notification.
  const cdp = await page.context().newCDPSession(page);
  // Chromium drops a notification that `getNotifications` finds not on screen yet: ask only once the worker has shown it.
  const worker = page.context().serviceWorkers()[0]!;
  await worker.evaluate(() => {
    const { registration } = self as unknown as { registration: ServiceWorkerRegistration };
    const show = registration.showNotification.bind(registration);
    registration.showNotification = async (...args) => {
      await show(...args);
      Object.assign(self, { shown: true });
    };
  });
  const registration = new Promise<string>((found) => cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => e.registrations[0] && found(e.registrations[0].registrationId)));
  await cdp.send('ServiceWorker.enable');
  const deliver = async (message: object) => cdp.send('ServiceWorker.deliverPushMessage', { origin: new URL(ctx.url).origin, registrationId: await registration, data: JSON.stringify(message) });
  const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [n.title, n.body, n.data as unknown]));
  await deliver({ tag: 'test', title: 'oIDE', body: 'Hello phone', open: 'notifications' });
  await expect.poll(() => worker.evaluate(() => (self as unknown as { shown?: boolean }).shown)).toBe(true);
  await expect.poll(shown).toEqual([['oIDE', 'Hello phone', { open: 'notifications' }]]);
  // One that says it is over takes it away.
  await deliver({ clear: 'test' });
  await expect.poll(shown).toEqual([]);

  // A tap with no page open leads here, and leaves nothing in the address.
  await page.goto('about:blank');
  await page.goto(`${ctx.url}#open=notifications`);
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications', exact: true })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  await expect(devices(page)).toContainText('My phone (this device)');

  const remove = main(page).getByRole('button', { name: 'Remove My phone' });
  await expectFingerSize(remove);
  await remove.tap();
  await expect(main(page)).toContainText('No device gets notifications yet.');
  await expect(turnOn).toBeVisible();
  await expect.poll(workers).toEqual([]);
  await page.context().close();
});

test('while notifications are paused a test is not sent, and it says until when', async () => {
  const page = await visit(ctx.url, { permission: 'granted', init: standIn });
  await openNotifications(page);
  await main(page).getByRole('button', { name: 'Turn on', exact: true }).tap();
  await expect(devices(page)).toHaveCount(1);
  const pause = (command: string, input?: unknown) => page.evaluate(([c, i]) => (window as unknown as { oide: { invoke(c: string, i: unknown): Promise<unknown> } }).oide.invoke(c as string, i), [command, input] as const);
  await pause('notifications.pause', { minutes: 30 });
  await main(page).getByRole('button', { name: /^Send a test to / }).tap();
  await expect(main(page).getByRole('status')).toContainText('Not sent: notifications are paused until');
  await pause('notifications.resume');
  await main(page).getByRole('button', { name: 'Turn off', exact: true }).tap();
  await expect(devices(page)).toHaveCount(0);
  await page.context().close();
});

test('over plain HTTP it says that notifications need HTTPS', async () => {
  const page = await visit(ctx.url.replace('127.0.0.1', PLAIN_HOST));
  await openNotifications(page);
  await expect(note(page)).toContainText('Notifications need HTTPS');
  await expect(main(page).getByRole('button', { name: 'Turn on', exact: true })).toHaveCount(0);
  await expectInReach(page);
  await phoneShot(page, AREA, 'https');
  await page.context().close();
});

test('refused for this site, it says where to allow them', async () => {
  const page = await visit(ctx.url, { permission: 'denied', init: standIn });
  await openNotifications(page);
  await expect(note(page)).toContainText('Notifications are blocked for this site');
  await expectInReach(page);
  await phoneShot(page, AREA, 'blocked');
  await page.context().close();
});

test('in Safari on an iPhone it says to add oIDE to the home screen first', async () => {
  // Safari has none of this in a tab, only in an app on the home screen.
  const page = await visit(ctx.url, { userAgent: IPHONE, init: (c) => c.addInitScript(() => void Reflect.deleteProperty(window, 'PushManager')) });
  await openNotifications(page);
  await expect(note(page)).toContainText('Add oIDE to the home screen first');
  await expect(note(page).getByRole('listitem')).toHaveCount(3);
  await expectInReach(page);
  await phoneShot(page, AREA, 'home-screen');
  await page.context().close();
});

test('another browser without push says so', async () => {
  const page = await visit(ctx.url, { init: (c) => c.addInitScript(() => void Reflect.deleteProperty(window, 'PushManager')) });
  await openNotifications(page);
  await expect(note(page)).toContainText('This browser has no push notifications');
  await page.context().close();
});

test('a tap on an alert about the Vault opens the request in Focus, or the unlock dialog', async () => {
  const opened = async (screen: string) => {
    await ctx.page.goto('about:blank');
    await ctx.page.goto(`${ctx.url}#open=${screen}`);
    return ctx.page;
  };
  const vault = (page: Page) => main(page).getByText(/^Unlocked since/);
  const invoke = (command: string, input?: unknown) => invoker(ctx.page)(command, input);
  const choose = invoke('projects.open', {});
  await ctx.page.getByRole('button', { name: 'Select this folder' }).tap();
  await ctx.page.getByRole('button', { name: 'Trust project' }).tap();
  const { id: projectId } = (await choose) as { id: string };
  await makeEntries(invoke, { server: true });

  // Answered meanwhile, or nothing to unlock: the Vault.
  for (const screen of ['vault-request', 'vault-unlock']) await expect(vault(await opened(screen))).toBeVisible();

  // It ends its turn without an answer, and the request stays open over the restart.
  await writeFile(join(ctx.userData, 'short-wait'), '');
  const agent = await askAs(invoke, projectId, 'Publish 1.14.1', { command: 'npm publish --tag push' });
  await expect.poll(() => asking(ctx.page), { timeout: 30_000 }).toEqual([agent]);
  let page = await opened('vault-request');
  await expect(main(page).getByRole('group', { name: 'Vault request' })).toContainText('npm publish --tag push');
  expect(new URL(page.url()).hash).toBe('');
  expect(await asking(page), 'the tap itself answers nothing').toEqual([agent]);
  await phoneShot(page, AREA, 'tap-request');

  await saidBy(invoke, agent);
  // At night the server restarts under the open page, which still thinks that the Vault is open. The worker gives it the tap.
  await expect(vault(await opened('vault-unlock'))).toBeVisible();
  await ctx.restart({ keepTab: true });
  page = ctx.page;
  await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'oide-open', open: 'vault-unlock' } })));
  const reload = page.getByRole('dialog', { name: 'Reload to open this' });
  await expect(reload).toBeVisible();
  await expectInReach(reload);
  await phoneShot(page, AREA, 'tap-old-page');
  await expectFingerSize(reload.getByRole('button', { name: 'Reload' }));
  await reload.getByRole('button', { name: 'Reload' }).tap();
  const unlock = page.getByRole('dialog', { name: 'Unlock the vault', exact: true });
  await expect(unlock).toContainText('1 agent waits for the vault.');
  await expectInReach(unlock);
  await phoneShot(page, AREA, 'tap-unlock');
  await unlock.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
  await unlock.getByRole('button', { name: 'Unlock' }).tap();
  await expect(unlock).toBeHidden();
  await expect(main(await opened('vault-request')).getByRole('group', { name: 'Vault request' })).toContainText('npm publish --tag push');
});
