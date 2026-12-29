import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { TelemetryStatus, WhatsNew as WhatsNewData, WhatsNewClose } from '@oide/protocol';
import { Button, Dialog, Logo } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../lib/bridge';
import { copySwatchOnClick } from '../lib/colourSwatches';
import { renderMarkdown } from '../lib/markdown';
import { useRouter } from '../stores/router';
import { useSettings } from '../stores/settings';
import { toast } from '../stores/ui';
import { CONSENT_DELAY_MS } from './TelemetryConsent';
import './WhatsNew.css';

/** After the first-run privacy question would have appeared, so the two never race. */
export const WHATS_NEW_DELAY_MS = CONSENT_DELAY_MS + 400;

/** "30 Nov 2026" from the changelog's `2026-11-30`. */
export function releaseDate(date: string | undefined): string | undefined {
  if (!date) return undefined;
  const d = new Date(`${date}T00:00:00`);
  return Number.isNaN(d.getTime()) ? undefined : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function openLink(url: string): void {
  void invokeOr('shell.openExternal', { url }, { ok: true as const }).catch((err: unknown) => toast(`Could not open ${url}: ${ipcErrorMessage(err)}`, 'error'));
}

/**
 * What's new after an update (docs/wiki/pages/whats-new.md). Main says what to show (`app.whatsNew`:
 * the bundled changelog since the version the user last ran); closing it in any way (Got it, Esc,
 * the scrim, the full-changelog link) records the version so it does not come back. When the
 * first-run privacy question is showing, it waits for the next launch instead of stacking on top. Over first-run setup
 * (someone who used oIDE before may open it) it waits until the person leaves that screen.
 */
export function WhatsNew() {
  const [data, setData] = useState<WhatsNewData | null>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const loaded = useSettings((s) => !!s.settings);
  const inSetup = useRouter((s) => s.route.screen === 'setup');

  useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void (async () => {
        const w = await invokeOr('app.whatsNew', undefined, null);
        if (cancelled || !w?.releases.length) return;
        const consent = await invokeOr('telemetry.status', undefined, null as TelemetryStatus | null).catch(() => null);
        if (cancelled || consent?.showPrompt) return;
        setData(w);
      })().catch(() => undefined);
    }, WHATS_NEW_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [loaded]);

  const html = useMemo(() => data?.releases.map((r) => ({ ...r, html: renderMarkdown(r.markdown) })) ?? [], [data]);

  const close = (via: WhatsNewClose) => {
    setData(null);
    void oide.invoke('app.whatsNewSeen', { via }).catch(() => undefined);
  };

  const onClick = (e: MouseEvent<HTMLElement>) => {
    if (copySwatchOnClick(e.target)) return;
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href') ?? '';
    if (/^https:\/\//i.test(href)) openLink(href);
  };

  const single = html.length === 1;
  return (
    <Dialog
      open={!!data && !inSetup}
      onClose={() => close('dismissed')}
      title={`What’s new in oIDE ${data?.version ?? ''}`}
      description={
        data?.previousVersion && !single ? `Everything since ${data.previousVersion}, newest first.` : undefined
      }
      icon={<Logo size={28} />}
      width={600}
      showClose
      initialFocus={primary}
      footer={
        <>
          {data?.changelogUrl && (
            <Button
              variant="secondary"
              onClick={() => {
                openLink(data.changelogUrl!);
                close('changelog');
              }}
            >
              Full changelog
            </Button>
          )}
          <Button ref={primary} variant="primary" onClick={() => close('button')}>
            Got it
          </Button>
        </>
      }
    >
      <div className="oide-whats-new max-h-[min(60vh,520px)] phone:max-h-none overflow-auto phone:overflow-visible -mx-1 px-1" data-testid="whats-new" onClick={onClick}>
        {html.map((r) => (
          <section key={r.version} aria-label={`Version ${r.version}`}>
            {!single && (
              <h3 className="oide-whats-new-version">
                <span>{r.version}</span>
                {releaseDate(r.date) && <span className="oide-whats-new-date">{releaseDate(r.date)}</span>}
              </h3>
            )}
            {/* Sanitised by DOMPurify in renderMarkdown. */}
            <div dangerouslySetInnerHTML={{ __html: r.html }} />
          </section>
        ))}
        {data?.truncated && <p className="oide-whats-new-more">Older versions are in the full changelog.</p>}
      </div>
    </Dialog>
  );
}
