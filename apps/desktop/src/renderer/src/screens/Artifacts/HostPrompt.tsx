/**
 * "Allow this site?" (ADR 0032). Artifact previews load nothing from the web unless the user allowed
 * the host. Every page main serves starts with a reporter (`__oide/net.js`) that posts
 * `oide-blocked-host` when CSP blocks a request to an https host; this bar asks the user about it:
 * - Allow once: this view of the artifact may load from the host until it closes.
 * - Always allow: every artifact may (Settings › Privacy › Sites artifact previews may load from).
 * - Deny: the host stays blocked and this view stops asking about it.
 * After an allow the frame reloads, and main serves it with the host in its CSP.
 *
 * The page can post anything, so each message is validated (PreviewNetMessage) and only ever names a
 * host in this bar; nothing is allowed without the user's click.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { PreviewNetMessage, type ArtifactHostScope } from '@oide/protocol';
import { Button, Icon } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { trackArtifactHostAnswered } from '../../lib/telemetry';
import { useSettings } from '../../stores/settings';
import { toast } from '../../stores/ui';

/** Hosts waiting for an answer in one view; a page reporting more is not asked about the rest. */
const MAX_PENDING = 20;

export type HostDecision = ArtifactHostScope | 'deny';

export interface HostPrompts {
  /** Hosts waiting for an answer, oldest first. */
  pending: string[];
  /** Bumped after each allow: part of the frame's key, so it reloads with the new CSP. */
  reloads: number;
  busy: boolean;
  decide(host: string, decision: HostDecision): Promise<void>;
}

/**
 * Listen to the preview frame for blocked hosts while `enabled`. Answers last as long as this view of
 * `artifactId`: on unmount (or another artifact) its `once` grants are dropped in main.
 */
export function useHostPrompts(artifactId: string, frame: RefObject<HTMLIFrameElement | null>, enabled: boolean): HostPrompts {
  const [pending, setPending] = useState<string[]>([]);
  const [reloads, setReloads] = useState(0);
  const [busy, setBusy] = useState(false);
  const answered = useRef(new Set<string>());
  const grantedOnce = useRef(false);
  const always = useSettings((s) => s.settings?.artifacts?.allowedHosts);
  const alwaysRef = useRef<readonly string[]>(always ?? []);
  alwaysRef.current = always ?? [];

  useEffect(() => {
    answered.current = new Set();
    setPending([]);
    return () => {
      if (grantedOnce.current) void oide.invoke('artifacts.forgetOnceHosts', { id: artifactId }).catch(() => undefined);
      grantedOnce.current = false;
    };
  }, [artifactId]);

  useEffect(() => {
    if (!enabled) return;
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win) return;
      const parsed = PreviewNetMessage.safeParse(e.data);
      if (!parsed.success) return;
      const { host } = parsed.data;
      if (answered.current.has(host) || alwaysRef.current.includes(host)) return;
      setPending((p) => (p.includes(host) || p.length >= MAX_PENDING ? p : [...p, host]));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [enabled, frame]);

  const decide = useCallback(
    async (host: string, decision: HostDecision) => {
      if (decision !== 'deny') {
        setBusy(true);
        try {
          await oide.invoke('artifacts.allowHost', { id: artifactId, host, scope: decision });
        } catch (err) {
          toast(`Could not allow ${host}: ${ipcErrorMessage(err)}`, 'error');
          return;
        } finally {
          setBusy(false);
        }
        if (decision === 'once') grantedOnce.current = true;
      }
      answered.current.add(host);
      setPending((p) => p.filter((h) => h !== host));
      if (decision !== 'deny') setReloads((n) => n + 1);
      trackArtifactHostAnswered(decision);
    },
    [artifactId],
  );

  return { pending, reloads, busy, decide };
}

/** The bar over the top of the preview: the first waiting host and the three answers. */
export function HostPromptBar({ prompts }: { prompts: HostPrompts }) {
  const host = prompts.pending[0];
  if (!host) return null;
  const more = prompts.pending.length - 1;
  return (
    <div
      role="alertdialog"
      aria-labelledby="oide-host-prompt-title"
      aria-describedby="oide-host-prompt-detail"
      className="absolute left-2 right-2 top-2 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-warn-line bg-card px-3 py-2.5 shadow-lg"
    >
      <Icon name="warning" size={16} className="text-warn shrink-0" />
      <div className="flex-1 min-w-[200px]">
        <div id="oide-host-prompt-title" className="text-[13px] text-ink">
          This preview wants to load content from <span className="font-mono text-[12.5px] text-ink break-all">{host}</span>
        </div>
        <div id="oide-host-prompt-detail" className="text-[11.5px] text-ink-3">
          Fonts, images, styles or scripts from this site. The site sees your IP address and what the page asks for.
          {more > 0 ? ` ${more} more ${more === 1 ? 'site is' : 'sites are'} waiting.` : ''}
        </div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <Button size={28} variant="ghost" disabled={prompts.busy} onClick={() => void prompts.decide(host, 'deny')}>
          Deny
        </Button>
        <Button size={28} variant="secondary" disabled={prompts.busy} onClick={() => void prompts.decide(host, 'once')}>
          Allow once
        </Button>
        <Button size={28} variant="primary" disabled={prompts.busy} onClick={() => void prompts.decide(host, 'always')}>
          Always allow
        </Button>
      </div>
    </div>
  );
}
