import { useMemo } from 'react';
import { create } from 'zustand';
import { ARTIFACT_PIN_LIMITS } from '@oide/protocol';
import { isPhone } from '@oide/ui';
import { isNotImplemented, oide } from '../../lib/bridge';
import { toast } from '../../stores/ui';
import { nextPinNumber, type FeedbackPin } from './model';

/**
 * The open view's working state that outlives one Viewer (draftStore.ts keeps drafts the same way):
 * - `pins`: preview comments per artifact id (point and comment). Kept in oIDE's database too
 *   (`artifacts.setPins`, `ui_state` key `artifact-pins:<id>`) and read when the artifact opens
 *   (`loadPins`), so they outlive a restart. Sending marks them sent (with the version and the agent);
 *   the user resolves them once the agent's next version lands, or reopens them to send again.
 * - `panelOpen`: whether the Agent panel is shown or collapsed to its strip (all artifacts).
 * - `agentPart`: the artifact whose agent a phone shows instead of the artifact (phone.tsx). Apart from
 *   `panelOpen`, so switching on a phone does not change what a wide window shows.
 * - `view`: Preview, Canvas (designs) or Code, the content pane's last choice for docs and designs.
 * - `conversation`: per artifact id, the Agent panel's selected conversation (an agent id, or
 *   `NEW_CONVERSATION` while a new one is being written); `artifactAgentOf` falls back to the newest.
 * - Pins linked both ways (not kept): `focus` is the last pin asked to be shown, from the tray (the
 *   preview outlines and scrolls to its element) or from a marker clicked in the preview (the tray
 *   opens and highlights its row); `lost` is, per artifact, the pins the preview could not place on
 *   the page it shows (their element is gone from this version); `repin` is the pin the next Comment
 *   pick moves to another element (Re-pin).
 * - `question` (not kept): the last "go to the question" ask (a research record's Answer): the Agent panel
 *   shows that conversation, puts the focus where the answer goes and clears it.
 * The design Preview's Size is kept across restarts in `previewSizeStore.ts`.
 */
export type ContentView = 'preview' | 'canvas' | 'code';

/** What a phone shows of an open artifact, one at a time. */
export type ArtifactPart = 'artifact' | 'agent';

/** A new pin's fields (the store numbers it and ticks it). */
export type NewPin = Omit<FeedbackPin, 'id' | 'n' | 'checked' | 'sent' | 'resolved'>;

/** Where a re-pinned comment now points (a Comment pick on the design preview). */
export type PinTarget = Pick<FeedbackPin, 'page' | 'selector' | 'tag' | 'text' | 'width'>;

/** A pin asked to be shown: from its tray row (`tray`) or its marker in the preview (`marker`). `seq` tells two asks apart. */
export interface PinFocus {
  artifactId: string;
  id: string;
  from: 'tray' | 'marker';
  seq: number;
}

/** A conversation's question asked to be shown (Answer on a research record's strip). `seq` tells two asks apart. */
export interface QuestionRequest {
  artifactId: string;
  agentId: string;
  seq: number;
}

interface FeedbackState {
  pins: Record<string, FeedbackPin[]>;
  panelOpen: boolean;
  agentPart: string | null;
  view: ContentView;
  conversation: Record<string, string>;
  /** Whether a design's Preview shows the Layers panel (the last choice, while the app runs). */
  layersOpen: boolean;
  setLayersOpen: (open: boolean) => void;
  /** Select a conversation in an artifact's Agent panel (an agent id, or `NEW_CONVERSATION`). */
  selectConversation: (artifactId: string, agentId: string) => void;
  /** Show or hide an artifact's Agent panel; on a phone, go to its agent or back to the artifact. */
  setPanelOpen: (artifactId: string, open: boolean) => void;
  /** The part of an artifact a phone shows; a wide window's panel stays as it is. */
  showPart: (artifactId: string, part: ArtifactPart) => void;
  setView: (view: ContentView) => void;
  /**
   * Adds a pin with the next marker number; returns it. At the limit (100 per artifact) the oldest
   * resolved pins make room; with none resolved nothing is added (a toast says why) and it returns undefined.
   */
  add: (artifactId: string, pin: NewPin) => FeedbackPin | undefined;
  update: (artifactId: string, id: string, patch: Partial<Pick<FeedbackPin, 'comment' | 'checked'>>) => void;
  remove: (artifactId: string, ids: readonly string[]) => void;
  /** Sending: the pins stay, marked sent to `agentId` on `version` (Sent · v5). */
  markSent: (artifactId: string, ids: readonly string[], sent: { version: number; agentId: string }) => void;
  /** Resolve: the agent's next version addressed them (hidden behind Show N resolved). */
  resolve: (artifactId: string, ids: readonly string[]) => void;
  /** Reopen: back to not sent (ticked), to send again. */
  reopen: (artifactId: string, ids: readonly string[]) => void;
  /** These pins now point at `page` (Variations › Use this one: a variant's page became the entry). */
  movePins: (artifactId: string, ids: readonly string[], page: string) => void;
  focus: PinFocus | null;
  /** Show a pin: its element in the preview (`tray`), or its row in the tray (`marker`). */
  focusPin: (artifactId: string, id: string, from: PinFocus['from']) => void;
  /** The ask was answered (the element outlined, the row opened): it does not come back on the next open. */
  clearFocus: (seq: number) => void;
  question: QuestionRequest | null;
  /** Go to a conversation's question: select it, open the Agent panel, and ask the panel to put the focus where the answer goes. */
  goToQuestion: (artifactId: string, agentId: string) => void;
  /** The ask was handled: hiding and showing the panel, or reopening the artifact, does not repeat it. */
  clearQuestion: (seq: number) => void;
  /** Per artifact: the page the preview shows and the ids of its pins whose element it could not find there. */
  lost: Record<string, { page: string; ids: readonly string[] }>;
  setLost: (artifactId: string, page: string, ids: readonly string[]) => void;
  /** Re-pin: the pin the next Comment pick on the preview moves (null: none). */
  repin: { artifactId: string; id: string } | null;
  setRepin: (repin: { artifactId: string; id: string } | null) => void;
  /** Point a pin at another element (its comment, number and state stay); it is no longer lost. */
  repinTo: (artifactId: string, id: string, target: PinTarget) => void;
  /**
   * Put pins back as they were (Undo of Variations › Use this one or Discard): a pin still there takes
   * these fields again (its page), a removed one comes back, renumbered past the others when its number
   * is taken meanwhile. Up to the limit (100 per artifact): the oldest resolved pins make room.
   */
  putBack: (artifactId: string, pins: readonly FeedbackPin[]) => void;
  reset: () => void;
}

const NONE: FeedbackPin[] = [];
let seq = 0;
let focusSeq = 0;
let questionSeq = 0;

/** A pin id unique across restarts (stored pins keep theirs). */
const newPinId = () => `pin-${Date.now().toString(36)}-${(++seq).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const cut = (s: string | undefined, max: number) => (s === undefined ? undefined : s.slice(0, max));

/** A pin's fields cut to what main keeps (`ArtifactPin`'s limits), so a save is never refused. */
function clampPin(pin: NewPin): NewPin {
  const L = ARTIFACT_PIN_LIMITS;
  const out: NewPin = { ...pin, text: pin.text.slice(0, L.text), comment: pin.comment.slice(0, L.comment) };
  const fields: Array<[keyof NewPin & ('page' | 'selector' | 'tag' | 'heading' | 'block'), number]> = [
    ['page', L.page],
    ['selector', L.selector],
    ['tag', 64],
    ['heading', L.short],
    ['block', 64],
  ];
  for (const [k, max] of fields) if (out[k] !== undefined) out[k] = cut(out[k], max);
  return out;
}

/* ------------------------------------------------------------------ persistence */

/** Per artifact: the stored pins being read (writes wait for it, so they never overwrite unread pins). */
const reading = new Map<string, Promise<void>>();
/** Per artifact: the last write, so writes land in order. */
const writing = new Map<string, Promise<void>>();

/**
 * Write an artifact's pins as they are when the write runs: after its stored pins were read (read now
 * if they were not, so they are never overwritten unread) and after any earlier write.
 */
function persist(artifactId: string): void {
  const before = Promise.all([loadPins(artifactId), writing.get(artifactId)]);
  const next = before
    .then(() => oide.invoke('artifacts.setPins', { id: artifactId, pins: useArtifactFeedback.getState().pins[artifactId] ?? [] }))
    .then(
      () => undefined,
      (err: unknown) => {
        if (!isNotImplemented(err)) console.warn('[oide] could not keep the comment pins', err);
      },
    );
  writing.set(artifactId, next);
}

/**
 * Read an artifact's stored pins (once per session; the Viewer calls it when the artifact opens). Pins
 * added before they arrive are kept after the stored ones, renumbered past them when a number is taken.
 */
export function loadPins(artifactId: string): Promise<void> {
  const known = reading.get(artifactId);
  if (known) return known;
  const p = oide
    .invoke('artifacts.pins', { id: artifactId })
    .then(
      ({ pins: stored }) => {
        if (!stored.length) return;
        const early = useArtifactFeedback.getState().pins[artifactId] ?? NONE;
        const ids = new Set(stored.map((x) => x.id));
        let merged: FeedbackPin[] = [...stored];
        for (const pin of early) {
          if (ids.has(pin.id)) continue;
          const taken = merged.some((x) => x.n === pin.n);
          merged.push(taken ? { ...pin, n: nextPinNumber(merged) } : pin);
        }
        merged = merged.slice(-ARTIFACT_PIN_LIMITS.pins);
        useArtifactFeedback.setState((s) => ({ pins: { ...s.pins, [artifactId]: merged } }));
        if (early.length) persist(artifactId);
      },
      () => undefined,
    );
  reading.set(artifactId, p);
  return p;
}

export const useArtifactFeedback = create<FeedbackState>((set, get) => {
  /** Change an artifact's pins and keep them. */
  const change = (artifactId: string, fn: (list: FeedbackPin[]) => FeedbackPin[]) => {
    const list = get().pins[artifactId];
    if (!list) return;
    const next = fn(list);
    if (next === list) return;
    set((s) => {
      if (next.length) return { pins: { ...s.pins, [artifactId]: next } };
      const { [artifactId]: _gone, ...others } = s.pins;
      return { pins: others };
    });
    persist(artifactId);
  };
  const patchIds = (ids: readonly string[], patch: (p: FeedbackPin) => FeedbackPin) => (list: FeedbackPin[]) =>
    list.some((p) => ids.includes(p.id)) ? list.map((p) => (ids.includes(p.id) ? patch(p) : p)) : list;
  return {
    pins: {},
    panelOpen: true,
    agentPart: null,
    view: 'preview',
    conversation: {},
    layersOpen: false,
    setLayersOpen: (layersOpen) => set({ layersOpen }),
    selectConversation: (artifactId, agentId) =>
      set((s) =>
        s.conversation[artifactId] === agentId
          ? s
          : { conversation: { ...s.conversation, [artifactId]: agentId } },
      ),
    setPanelOpen: (artifactId, open) => {
      get().showPart(artifactId, open ? 'agent' : 'artifact');
      if (!isPhone()) set({ panelOpen: open });
    },
    showPart: (artifactId, part) =>
      set((s) => (part === 'agent' ? { agentPart: artifactId } : s.agentPart === artifactId ? { agentPart: null } : s)),
    setView: (view) => set({ view }),
    add: (artifactId, pin) => {
      let list = get().pins[artifactId] ?? NONE;
      if (list.length >= ARTIFACT_PIN_LIMITS.pins) {
        // Make room: the oldest resolved pins go first.
        const resolved = list.filter((p) => p.resolved);
        const drop = new Set(resolved.slice(0, list.length - ARTIFACT_PIN_LIMITS.pins + 1).map((p) => p.id));
        if (list.length - drop.size >= ARTIFACT_PIN_LIMITS.pins) {
          toast(`An artifact keeps at most ${ARTIFACT_PIN_LIMITS.pins} comments. Remove or resolve some first.`, 'info');
          return undefined;
        }
        list = list.filter((p) => !drop.has(p.id));
      }
      const next: FeedbackPin = { ...clampPin(pin), id: newPinId(), n: nextPinNumber(list), checked: true };
      set((s) => ({ pins: { ...s.pins, [artifactId]: [...list, next] } }));
      persist(artifactId);
      return next;
    },
    update: (artifactId, id, patch) =>
      change(
        artifactId,
        patchIds([id], (p) => ({ ...p, ...patch, ...(patch.comment !== undefined ? { comment: patch.comment.slice(0, ARTIFACT_PIN_LIMITS.comment) } : {}) })),
      ),
    remove: (artifactId, ids) => change(artifactId, (list) => (list.some((p) => ids.includes(p.id)) ? list.filter((p) => !ids.includes(p.id)) : list)),
    markSent: (artifactId, ids, sent) =>
      change(
        artifactId,
        patchIds(ids, (p) => {
          const { resolved: _r, ...rest } = p;
          return { ...rest, checked: false, sent: { version: sent.version, agentId: sent.agentId, at: Date.now() } };
        }),
      ),
    resolve: (artifactId, ids) => change(artifactId, patchIds(ids, (p) => ({ ...p, resolved: true }))),
    reopen: (artifactId, ids) =>
      change(
        artifactId,
        patchIds(ids, (p) => {
          const { sent: _s, resolved: _r, ...rest } = p;
          return { ...rest, checked: true };
        }),
      ),
    movePins: (artifactId, ids, page) =>
      change(artifactId, (list) => (ids.length && list.some((p) => ids.includes(p.id)) ? list.map((p) => (ids.includes(p.id) ? { ...p, page: page.slice(0, ARTIFACT_PIN_LIMITS.page) } : p)) : list)),
    focus: null,
    focusPin: (artifactId, id, from) => set({ focus: { artifactId, id, from, seq: ++focusSeq } }),
    clearFocus: (n) => set((s) => (s.focus?.seq === n ? { focus: null } : s)),
    question: null,
    goToQuestion: (artifactId, agentId) => {
      get().selectConversation(artifactId, agentId);
      get().setPanelOpen(artifactId, true);
      set({ question: { artifactId, agentId, seq: ++questionSeq } });
    },
    clearQuestion: (n) => set((s) => (s.question?.seq === n ? { question: null } : s)),
    lost: {},
    setLost: (artifactId, page, ids) =>
      set((s) => {
        const was = s.lost[artifactId];
        if (was && was.page === page && was.ids.length === ids.length && was.ids.every((x, i) => x === ids[i])) return s;
        if (!ids.length && !was) return s;
        return { lost: { ...s.lost, [artifactId]: { page, ids: [...ids] } } };
      }),
    repin: null,
    setRepin: (repin) => set({ repin }),
    repinTo: (artifactId, id, target) => {
      const L = ARTIFACT_PIN_LIMITS;
      change(
        artifactId,
        patchIds([id], (p) => {
          const { width: _w, ...rest } = p;
          return {
            ...rest,
            page: cut(target.page, L.page),
            selector: cut(target.selector, L.selector),
            tag: cut(target.tag, 64),
            text: target.text.slice(0, L.text),
            ...(target.width ? { width: target.width } : {}),
          };
        }),
      );
      set((s) => {
        const was = s.lost[artifactId];
        return was?.ids.includes(id) ? { lost: { ...s.lost, [artifactId]: { page: was.page, ids: was.ids.filter((x) => x !== id) } } } : s;
      });
    },
    putBack: (artifactId, pins) => {
      if (!pins.length) return;
      const byId = new Map(pins.map((p) => [p.id, p]));
      const list = (get().pins[artifactId] ?? NONE).map((p) => byId.get(p.id) ?? p);
      const kept = new Set(list.map((p) => p.id));
      let next = [...list];
      for (const pin of pins) {
        if (kept.has(pin.id)) continue;
        next.push(next.some((x) => x.n === pin.n) ? { ...pin, n: nextPinNumber(next) } : pin);
      }
      if (next.length > ARTIFACT_PIN_LIMITS.pins) {
        const drop = new Set(next.filter((p) => p.resolved).slice(0, next.length - ARTIFACT_PIN_LIMITS.pins).map((p) => p.id));
        next = next.filter((p) => !drop.has(p.id)).slice(-ARTIFACT_PIN_LIMITS.pins);
      }
      set((s) => ({ pins: { ...s.pins, [artifactId]: next } }));
      persist(artifactId);
    },
    reset: () => {
      reading.clear();
      writing.clear();
      set({ pins: {}, panelOpen: true, agentPart: null, view: 'preview', conversation: {}, layersOpen: false, focus: null, question: null, lost: {}, repin: null });
    },
  };
});

/** An artifact's pins (a stable empty list when there are none). */
export function usePins(artifactId: string): FeedbackPin[] {
  return useArtifactFeedback((s) => s.pins[artifactId] ?? NONE);
}

const NO_IDS: readonly string[] = [];

/** The ids of an artifact's pins whose element the preview could not find on the page it shows. */
export function useLostPins(artifactId: string): { page: string; ids: readonly string[] } {
  const lost = useArtifactFeedback((s) => s.lost[artifactId]);
  return lost ?? { page: '', ids: NO_IDS };
}

/** An artifact's pins that still show a marker on the preview: not sent yet or sent (resolved ones do not). */
export function useMarkerPins(artifactId: string): FeedbackPin[] {
  const pins = usePins(artifactId);
  return useMemo(() => (pins.some((p) => p.resolved) ? pins.filter((p) => !p.resolved) : pins), [pins]);
}
