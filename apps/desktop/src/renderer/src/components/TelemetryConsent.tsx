import { useEffect, useRef, useState } from 'react';
import type { TelemetryStatus } from '@oide/protocol';
import { Button, Dialog, Logo } from '@oide/ui';
import { invokeOr, oide } from '../lib/bridge';
import { usePrivacyQuestion } from '../stores/privacyQuestion';
import { useSettings } from '../stores/settings';
import { usePrivacyQuestionWaits } from '../stores/setup';

/** Shown this long after the window is ready (or setup was left), so it never races the first paint or a native dialog. */
export const CONSENT_DELAY_MS = 1200;

/** The categories the first-run question and Settings › Privacy list ("What's included"). */
export const INCLUDED: Array<{ title: string; detail: string }> = [
  {
    title: 'Screens you open',
    detail: 'Agents, Focus, Files, Settings › Privacy… as names only, never what is on them.',
  },
  {
    title: 'Features you use',
    detail:
      'For example: an agent was started (model family, effort, permission mode), a permission was answered, a search ran, a setting changed (which one, never its value).',
  },
  {
    title: 'Counts and timings',
    detail:
      'Start-up time, how long agent runs take, how many agents, subagents and tokens, in coarse ranges.',
  },
  { title: 'Performance', detail: 'Render and response times, memory use in coarse ranges.' },
  {
    title: 'Crash and error reports',
    detail:
      'The kind of error, its message with paths, names, links and tokens removed, and where it happened in oIDE’s own code.',
  },
  {
    title: 'Your setup',
    detail:
      'oIDE, Claude Code CLI and Electron versions, operating system, language, screen size range, and a random install id made when you agree.',
  },
];

export const NEVER_SENT =
  'Never sent: your code, prompts or agent output, file names or paths, project, repository or branch names, commit messages, artifacts, settings values, the links you open, or anything about your Claude account.';

/**
 * The first-run question (ADR 0011). Appears once the window is ready, when main says it should
 * (not answered yet, and closed without a choice on fewer than two launches). Closing it (Esc, the
 * scrim) counts as "not now": it may come back on the next launch, at most twice in all. It never shows over first-run
 * setup, nor before the one that opened by itself was left, in any window (wiki telemetry.md).
 */
export function TelemetryConsent() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const primary = useRef<HTMLButtonElement>(null);
  const waits = usePrivacyQuestionWaits();
  const due = useSettings((s) => !!s.settings) && !waits;
  // Answered in another window, or in Settings.
  const answered = useSettings((s) => s.settings?.privacy.consentAnswered ?? false);

  useEffect(() => {
    if (!due) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void invokeOr('telemetry.status', undefined, null as TelemetryStatus | null).then(
        (s) => {
          if (cancelled) return;
          setOpen(!!s?.showPrompt);
          usePrivacyQuestion.setState({ over: !s?.showPrompt });
          if (!s?.showPrompt) return;
          void oide.invoke('telemetry.consent', { choice: 'shown' }).catch(() => undefined);
        },
        () => void (cancelled || usePrivacyQuestion.setState({ over: true })),
      );
    }, CONSENT_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [due]);

  useEffect(() => {
    if (!answered) return;
    setOpen(false);
    usePrivacyQuestion.setState({ over: true });
  }, [answered]);

  const answer = async (choice: 'accept' | 'decline' | 'later') => {
    setBusy(true);
    try {
      await oide.invoke('telemetry.consent', { choice });
    } catch {
      /* main decides; closing is always fine */
    }
    setBusy(false);
    setOpen(false);
    usePrivacyQuestion.setState({ over: true });
  };

  return (
    <Dialog
      open={open && !waits}
      onClose={() => void answer('later')}
      title="Help make oIDE better for you"
      icon={<Logo size={28} />}
      width={520}
      initialFocus={primary}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={() => void answer('decline')}>
            No thanks
          </Button>
          <Button ref={primary} variant="primary" disabled={busy} onClick={() => void answer('accept')}>
            Share usage and crash reports
          </Button>
        </>
      }
    >
      {/* The body scrolls inside the dialog's max height, so on a short window (a 13" laptop, a CI
          runner's 668px window) "What's included" never pushes the two answers off the screen. */}
      <div
        className="flex flex-col gap-3 min-h-0 overflow-y-auto text-[13px] text-ink-2 leading-[1.5]"
        data-testid="telemetry-consent"
      >
        <p className="m-0">
          oIDE gets better when we can see how it is really used and where it breaks. Sharing anonymous usage
          and crash reports is the most helpful thing you can do to make it work better for you.
        </p>
        <p className="m-0">
          <span className="text-ink font-semibold">
            No personal data, code, prompts or project information is ever sent
          </span>
          , only how the app is used.
        </p>
        <details className="rounded-lg border border-line-2 bg-panel px-3 py-2">
          <summary className="cursor-pointer text-ink text-[12.5px] font-semibold">What’s included</summary>
          <ul className="m-0 mt-2 pl-4 flex flex-col gap-1.5 text-[12.5px]">
            {INCLUDED.map((i) => (
              <li key={i.title}>
                <span className="text-ink">{i.title}:</span> {i.detail}
              </li>
            ))}
          </ul>
          <p className="m-0 mt-2 text-[12px] text-ink-3">{NEVER_SENT}</p>
        </details>
        <p className="m-0 text-[12px] text-ink-3">
          With No thanks, oIDE still sends which screen is open, with a random id that lasts until you quit
          and nothing else, so we can count how many copies are running. You can change this any time in
          Settings › Privacy.
        </p>
      </div>
    </Dialog>
  );
}
