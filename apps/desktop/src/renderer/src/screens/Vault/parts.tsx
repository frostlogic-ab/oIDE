import { EmptyState, Icon } from '@oide/ui';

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
