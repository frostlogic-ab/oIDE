import { z } from 'zod';
import type { UiOpenRequest } from './ui-open.js';

/**
 * Notifications on a phone or another device (web mode only, ADR 0069, docs/wiki/pages/web-mode.md › Notifications): the
 * server sends them with Web Push, through the push service of the browser's maker. What a message can say is this fixed
 * list, so no agent title, project or other content can reach it.
 */

/** The screens a tap on a notification opens. The service worker passes on only this name. */
export const PushScreen = z.enum(['notifications']);
export type PushScreen = z.infer<typeof PushScreen>;

/** Where each `PushScreen` leads in the window. */
export const PUSH_SCREENS: Readonly<Record<PushScreen, UiOpenRequest>> = {
  notifications: { to: 'settings', section: 'notify' },
};

/** Every message oIDE can send. Fixed words only. */
export const PUSH_MESSAGES = {
  test: { title: 'oIDE', body: 'Test notification. This device can get notifications from your oIDE server.', open: 'notifications' },
} as const satisfies Record<string, { title: string; body: string; open: PushScreen }>;
export type PushKind = keyof typeof PUSH_MESSAGES;

/** The page's address when a tap opens a new window: `/#open=<screen>`. */
export const PUSH_OPEN_HASH = '#open=';

/** Most devices one server keeps. */
export const PUSH_DEVICES_MAX = 20;
export const PUSH_NAME_MAX = 60;

const base64Url = (chars: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${chars}}$`));

/** The browser's `PushSubscription`: the address of its push service, and the keys only this device can read with. */
export const PushSubscriptionInput = z.object({
  endpoint: z.string().min(1).max(2048),
  keys: z.object({
    /** An uncompressed P-256 point, 65 bytes. */
    p256dh: base64Url(87),
    /** 16 bytes. */
    auth: base64Url(22),
  }),
});
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionInput>;

/** A device as Settings lists it. Never its push address or keys. */
export const PushDevice = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(PUSH_NAME_MAX),
  createdAt: z.number().int(),
  /** The push service last accepted a message for it. */
  lastSuccessAt: z.number().int().optional(),
});
export type PushDevice = z.infer<typeof PushDevice>;

export const PushStatus = z.object({
  /** The server's public key, which the browser subscribes with (base64url). */
  publicKey: base64Url(87),
  devices: z.array(PushDevice),
  /** The device that asked (`endpoint`), when it is on. */
  thisDevice: z.string().optional(),
});
export type PushStatus = z.infer<typeof PushStatus>;

/**
 * How a send to one device ended. `sent`: the push service took it (that is not yet on the screen). `gone`: the device no
 * longer takes notifications, and was removed. `refused`: its address is not a public HTTPS address. `failed`: the push
 * service could not be reached or refused the message. `paused` (Do not disturb) and `limited` (too many this hour): not sent.
 */
export const PushOutcome = z.enum(['sent', 'gone', 'refused', 'failed', 'paused', 'limited']);
export type PushOutcome = z.infer<typeof PushOutcome>;
export const PushTestResult = z.object({
  outcome: PushOutcome,
  /** `paused` and `limited`: when a message can be sent again (ms). */
  until: z.number().int().optional(),
});
export type PushTestResult = z.infer<typeof PushTestResult>;
