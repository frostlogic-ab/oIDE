/* global self */
// oIDE's service worker (web mode, ADR 0069): it shows notifications, takes them away and opens the right screen on a tap.
// It keeps nothing and has no `fetch` listener, so it never stands between the page and the server.
// Served as it is at /push-worker.js (server/web-app.ts); registered when a person turns notifications on.

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data.json() ?? {};
  } catch {
    // Browsers want something shown for every message, so an unreadable one gets the words below.
  }
  // What the notification was about is over: answered, or unlocked elsewhere.
  if (message.clear) {
    event.waitUntil(self.registration.getNotifications({ tag: String(message.clear) }).then((shown) => shown.forEach((n) => n.close())));
    return;
  }
  event.waitUntil(
    self.registration.showNotification(message.title || 'oIDE', {
      body: message.body || 'Open oIDE to see what is new.',
      icon: '/icon-256.png',
      tag: message.tag || 'oide',
      // One that takes the place of an older one makes itself heard too.
      renotify: true,
      data: { open: message.open },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const open = String(event.notification.data?.open ?? '');
  const show = async () => {
    const pages = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => c.frameType === 'top-level');
    const page = pages.find((c) => c.focused) ?? pages[0];
    if (!page) return self.clients.openWindow(`/#open=${encodeURIComponent(open)}`);
    page.postMessage({ type: 'oide-open', open });
    return page.focus();
  };
  event.waitUntil(show());
});
