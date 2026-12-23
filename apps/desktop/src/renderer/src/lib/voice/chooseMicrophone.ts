/**
 * Which microphone oIDE listens with (wiki voice-in.md › Which microphone).
 *
 * The browser's id of a device is a hash that can change between runs, so the person's choice is an id and a name:
 * the id if it is connected, else the one connected device with that name. When neither is there, oIDE listens with
 * the system default (else another device) and says so. The choice itself is never replaced by the fallback.
 *
 * Names stay on this computer: nothing here logs them.
 */

/** What the person picked in Settings › Orchestrator; no id = the system default. */
export interface MicrophoneChoice {
  id?: string | undefined;
  label?: string | undefined;
}

/** What is used of a `MediaDeviceInfo` (audio inputs only). */
export type ListedMicrophone = Pick<MediaDeviceInfo, 'deviceId' | 'label'> & Partial<Pick<MediaDeviceInfo, 'groupId'>>;

export interface MicrophoneFallback {
  /** No device has the choice's id or name, or more than one has its name (oIDE does not guess which). */
  reason: 'missing' | 'ambiguous';
  /** The device to open; unset = the system default. */
  deviceId?: string;
  /** The name of the microphone used instead, when it is known. */
  label?: string;
}

export type MicrophonePick =
  /** Nothing picked: the system default. */
  | { kind: 'default' }
  /** `save`: the choice as it should be stored now (a new id, or a name that was not stored yet). */
  | { kind: 'chosen'; deviceId: string; save?: { id: string; label: string } }
  /** The list is empty, or its ids or names are hidden: open the default, then list again. */
  | { kind: 'unknown' }
  | ({ kind: 'fallback' } & MicrophoneFallback);

/** The longest name stored (`OrchestratorSettings.microphoneLabel`). */
const LABEL_MAX = 512;
export const microphoneName = (label: string): string => label.slice(0, LABEL_MAX);

/** Chromium lists the system's defaults again under these ids. */
const ALIASES = ['default', 'communications'];
/** The devices themselves, without the system's aliases for them or entries whose id is hidden. */
export const realMicrophones = <T extends ListedMicrophone>(devices: readonly T[]): T[] => devices.filter((d) => d.deviceId !== '' && !ALIASES.includes(d.deviceId));

export function chooseMicrophone(choice: MicrophoneChoice, devices: readonly ListedMicrophone[]): MicrophonePick {
  const { id, label } = choice;
  if (!id) return { kind: 'default' };
  if (!devices.some((d) => d.deviceId)) return { kind: 'unknown' };
  const real = realMicrophones(devices);
  const byId = real.find((d) => d.deviceId === id);
  if (byId) {
    const name = microphoneName(byId.label);
    return { kind: 'chosen', deviceId: id, ...(name && name !== label ? { save: { id, label: name } } : {}) };
  }
  if (label && real.length > 0 && real.every((d) => !d.label)) return { kind: 'unknown' };
  const named = label ? real.filter((d) => microphoneName(d.label) === label) : [];
  if (named.length === 1) return { kind: 'chosen', deviceId: named[0]!.deviceId, save: { id: named[0]!.deviceId, label: label! } };
  return { kind: 'fallback', ...fallbackMicrophone(devices, named.length > 1 ? 'ambiguous' : 'missing') };
}

/** The system default, else another connected device. `not`: a device that would not open. */
export function fallbackMicrophone(devices: readonly ListedMicrophone[], reason: MicrophoneFallback['reason'], not?: string): MicrophoneFallback {
  const real = realMicrophones(devices).filter((d) => d.deviceId !== not);
  const alias = devices.find((d) => d.deviceId === 'default');
  if (!alias && real[0]) return { reason, deviceId: real[0].deviceId, ...(real[0].label ? { label: real[0].label } : {}) };
  // The alias is named "Default - Headset" (in the system's language): show the device's own name.
  const same = alias && (real.find((d) => d.label && alias.label.endsWith(d.label)) ?? real.find((d) => d.label && d.groupId && d.groupId === alias.groupId));
  const label = same?.label ?? alias?.label;
  return { reason, ...(label ? { label } : {}) };
}

/** The pill's line while a fallback listens. */
export function fallbackNotice(choice: MicrophoneChoice, f: MicrophoneFallback): string {
  const used = f.label ?? 'the system default microphone';
  if (f.reason === 'ambiguous') return `More than one connected microphone is called ${choice.label}. Listening with ${used}; pick yours in Settings › Orchestrator.`;
  return `${choice.label ?? 'Your chosen microphone'} isn't connected. Listening with ${used} instead.`;
}

/** The browser found no such device (its message can be empty, so the error's name counts too). */
export function isMissingMicrophone(err: unknown): boolean {
  const e = err as { name?: unknown; message?: unknown } | null | undefined;
  return /NotFound|Overconstrained|Requested device not found/i.test(`${String(e?.name ?? '')} ${String(e?.message ?? err)}`);
}

export interface OpenedMicrophone<M> {
  mic: M;
  /** Set when the person's choice could not be used. */
  fallback?: MicrophoneFallback;
  /** The choice as it should be stored now. */
  save?: { id: string; label: string };
}

/** Open the person's choice, or once the fallback when it is not connected. */
export async function openChosenMicrophone<M extends { close(): void }>(
  choice: MicrophoneChoice,
  d: { open(o: { deviceId?: string }): Promise<M>; list(): Promise<readonly ListedMicrophone[]> },
): Promise<OpenedMicrophone<M>> {
  if (!choice.id) return { mic: await d.open({}) };
  let pick = chooseMicrophone(choice, await d.list());
  /** The default, opened only to see ids and names. */
  let first: M | undefined;
  try {
    if (pick.kind === 'unknown') {
      first = await d.open({});
      pick = chooseMicrophone(choice, await d.list());
    }
    let fallback: MicrophoneFallback;
    if (pick.kind === 'fallback') {
      const { kind: _, ...f } = pick;
      fallback = f;
    } else {
      // Still hidden: only asking for the saved id can tell.
      const deviceId = pick.kind === 'chosen' ? pick.deviceId : choice.id;
      try {
        return { mic: await d.open({ deviceId }), ...(pick.kind === 'chosen' && pick.save ? { save: pick.save } : {}) };
      } catch (err) {
        if (!isMissingMicrophone(err)) throw err;
        fallback = fallbackMicrophone(await d.list(), 'missing', deviceId);
      }
    }
    const { deviceId } = fallback;
    if (first && !deviceId) {
      const mic = first;
      first = undefined;
      return { mic, fallback };
    }
    return { mic: await d.open(deviceId ? { deviceId } : {}), fallback };
  } finally {
    first?.close();
  }
}
