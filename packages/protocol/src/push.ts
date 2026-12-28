import { z } from 'zod';
import type { UiOpenRequest } from './ui-open.js';

/**
 * Notifications on a phone or another device (web mode only, ADR 0069, docs/wiki/pages/web-mode.md › Notifications): the
 * server sends them with Web Push, through the push service of the browser's maker. What a message can say is this fixed
 * list and a number of agents, so no agent title, project or other content can reach it.
 */

/** The screens a tap on a notification opens. The service worker passes on only this name. */
export const PushScreen = z.enum(['notifications', 'vault-unlock', 'vault-request']);
export type PushScreen = z.infer<typeof PushScreen>;

/**
 * Where each `PushScreen` leads in the window. `vault-unlock` is the dialog, `vault-request` the agent in Focus that asks: the
 * window finds out itself which one that is, as the notification does not say.
 */
export const PUSH_SCREENS: Readonly<Record<PushScreen, UiOpenRequest | { to: 'vault-unlock' } | { to: 'vault-request' }>> = {
  notifications: { to: 'settings', section: 'notify' },
  'vault-unlock': { to: 'vault-unlock' },
  'vault-request': { to: 'vault-request' },
};

/** A device shows one notification of a tag at a time: a newer one takes its place, and `PushService.clear` takes it away. */
export type PushTag = 'test' | 'vault-locked' | 'vault-request';

interface PushWords {
  tag: PushTag;
  /** Fixed words; `{agents}` is the one thing filled in, with a number: "1 agent", "3 agents". */
  title: string;
  body: string;
  /** Instead of `title` and `body` for more than one agent. */
  several?: { title: string; body: string };
  open: PushScreen;
}

/** Every message oIDE can send. Fixed words only: they pass through another company's service and show on a locked phone. */
export const PUSH_MESSAGES = {
  test: { tag: 'test', title: 'oIDE', body: 'Test notification. This device can get notifications from your oIDE server.', open: 'notifications' },
  /** oIDE restarted, and no agent waits yet. */
  'vault-locked': { tag: 'vault-locked', title: 'The vault is locked', body: 'oIDE restarted. Agents cannot use the vault until you unlock it.', open: 'vault-unlock' },
  'vault-waiting': {
    tag: 'vault-locked',
    title: 'The vault is locked',
    body: '{agents} waits until you unlock it.',
    several: { title: 'The vault is locked', body: '{agents} wait until you unlock it.' },
    open: 'vault-unlock',
  },
  'vault-request': {
    tag: 'vault-request',
    title: 'An agent asks for access',
    body: 'Open oIDE to see what it needs from the vault, and answer.',
    several: { title: '{agents} ask for access', body: 'Open oIDE to see what they need from the vault, and answer.' },
    open: 'vault-request',
  },
} as const satisfies Record<string, PushWords>;
export type PushKind = keyof typeof PUSH_MESSAGES;

/** What the service worker gets to show. */
export type PushMessage = Pick<PushWords, 'tag' | 'title' | 'body' | 'open'>;

/** The message of a kind. `agents`: how many it is about, for the kinds that say so. */
export function pushMessage(kind: PushKind, agents = 1): PushMessage {
  const { tag, open, several, ...one }: PushWords = PUSH_MESSAGES[kind];
  const count = agents === 1 ? '1 agent' : `${Number(agents)} agents`;
  const { title, body } = agents > 1 && several ? several : one;
  return { tag, title: title.replace('{agents}', count), body: body.replace('{agents}', count), open };
}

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
  /** It is told that the Vault is locked and that an agent asks for access. On when the device is turned on. */
  vaultAlerts: z.boolean(),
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
