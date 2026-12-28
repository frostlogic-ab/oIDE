import { useId, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import type { VaultEntryKind, VaultEntrySummary } from '@oide/protocol';
import { Button, EmptyState, Icon, type IconName } from '@oide/ui';
import { copyText } from '../Focus/actions';
import { MAIN_MIN_CLASS } from '../../lib/panels';
import { usePhone } from '../../lib/phone';
import { onResize } from '../../lib/roomAbove';

/** `secret`: what the entry keeps hidden. `noun`: what the person calls it in a sentence. */
export const KINDS: Record<VaultEntryKind, { icon: IconName; name: string; secret: string; noun: string }> = {
  token: { icon: 'asterisk', name: 'Token', secret: 'Value', noun: 'token' },
  login: { icon: 'person', name: 'Login', secret: 'User name and password', noun: 'login' },
  'ssh-key': { icon: 'key', name: 'SSH key', secret: 'Private key', noun: 'key' },
  file: { icon: 'file', name: 'File', secret: 'Text', noun: 'file' },
};

/** Where the credential was given out, as far as its hosts and commands say. */
function atProvider({ hosts, commands }: VaultEntrySummary): string {
  const all = [...hosts, ...commands];
  if (all.every((p) => /(^|\.)github\.com(:\d+)?$/.test(p))) return 'on GitHub';
  if (all.every((p) => /^npm /.test(p))) return 'at npm';
  return all.length === 1 && hosts.length === 1 ? `at ${hosts[0]}` : 'at its provider';
}

/** What ends the credential itself, which the Vault cannot: "Revoke it at npm too". */
export function endItToo(entry: VaultEntrySummary): string {
  const how = entry.kind === 'login' ? 'Change the password' : entry.kind === 'ssh-key' ? 'Delete it' : 'Revoke it';
  return `${how} ${atProvider(entry)} too`;
}

/** The words that say the state. They take the focus when what had it is gone, so a screen reader says what changed. */
export function StateText({ children, className, ref }: { children: ReactNode; className?: string; ref: Ref<HTMLElement> }) {
  return (
    <b ref={ref} tabIndex={-1} className={`font-semibold outline-none ${className ?? ''}`}>
      {children}
    </b>
  );
}

/** The screen's main area under its title, with the panel beside it. */
export function VaultPage({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex-1 min-w-0 min-h-0 flex">
      <main className={`relative flex-1 ${MAIN_MIN_CLASS} h-full overflow-y-auto px-6 py-5 phone:px-4 phone:py-4 box-border bg-ground`} data-testid="vault-screen">
        <div className="max-w-[860px] mx-auto flex flex-col text-[13px]">
          {/* The header of a phone says it already. */}
          <h1 className="phone:sr-only m-0 mb-1.5 text-[18px] font-semibold">Vault</h1>
          <p className="m-0 text-[12.5px] text-ink-3 leading-[1.45]">Credentials and SSH keys that agents can use, but only with your permission.</p>
          {children}
        </div>
      </main>
      {aside}
    </div>
  );
}

/** The row of buttons at the lower edge of the panel. On a phone toasts stand above it, not on it (`--toast-lift`, components/frame/BottomLines.tsx). */
export function PanelActions({ children }: { children: ReactNode }) {
  const phone = usePhone();
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = row.current;
    if (!phone || !el) return;
    const root = document.documentElement.style;
    const stop = onResize([el], () => root.setProperty('--toast-lift', `${el.offsetHeight}px`));
    return () => {
      stop();
      root.removeProperty('--toast-lift');
    };
  }, [phone]);
  return (
    <div ref={row} className="shrink-0 flex flex-wrap justify-end gap-2 px-4 py-3 border-t border-line">
      {children}
    </div>
  );
}

/** An SSH key's public half, which is no secret. */
export function PublicKey({ line }: { line: string }) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 px-3 py-2 rounded-md border border-line-2 bg-chrome">
      <code id={id} data-testid="vault-public-key" className="flex-1 min-w-0 font-mono text-[11.5px] leading-[1.55] text-ink-code wrap-anywhere select-text">
        {line}
      </code>
      <Button icon="copy" aria-describedby={id} onClick={() => void copyText(line, 'Public key copied')}>
        Copy
      </Button>
    </div>
  );
}

/** "github.com", or "npm publish and npm view": the hosts and commands of an entry, or some of them, in a sentence. */
export function Places({ places }: { places: readonly string[] }) {
  return places.map((p, i) => (
    <span key={p}>
      {i > 0 && (i === places.length - 1 ? ' and ' : ', ')}
      <span className="font-mono text-[12px] wrap-anywhere">{p}</span>
    </span>
  ));
}

/** What access to the entry covers. `children`: the words before its hosts and commands. */
export function Covers({ entry, children }: { entry: VaultEntrySummary; children: string }) {
  return (
    <div className="flex items-start gap-2 text-[12.5px] leading-[1.45] text-ink-2">
      <Icon name="info" size={15} className="text-ink-3 shrink-0 mt-px" />
      <span className="min-w-0">
        {children} <Places places={[...entry.hosts, ...entry.commands]} />.
      </span>
    </div>
  );
}

/** What went wrong with a form as a whole: no connection, or the Vault was locked meanwhile. */
export function FormProblem({ text }: { text: string | undefined }) {
  if (!text) return null;
  return (
    <p role="alert" className="m-0 text-[12.5px] leading-[1.45] text-bad">
      {text}
    </p>
  );
}

export const NEEDS_HTTPS = 'The vault needs HTTPS';
export const NEEDS_HTTPS_WHY = 'This page came over plain HTTP. Open oIDE with an https:// address, or on the server itself at localhost.';

/** On a server, for a page that came over plain HTTP: a passphrase would travel in the open. */
export function NeedsHttps({ className }: { className?: string }) {
  return (
    <EmptyState
      size="compact"
      className={className}
      title={
        <>
          <Icon name="warning" size={14} className="text-warn shrink-0" />
          {NEEDS_HTTPS}
        </>
      }
      description={NEEDS_HTTPS_WHY}
    />
  );
}
