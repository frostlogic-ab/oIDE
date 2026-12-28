import { Suspense, lazy } from 'react';
import { DEFAULT_ACCOUNT } from '@oide/protocol';
import { Button, Dialog, Spinner } from '@oide/ui';
import { useAccounts } from '../../stores/accounts';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useCli } from '../../stores/cli';
import { SIGN_IN_GROUP, useTerminals } from '../../stores/terminals';

const TerminalView = lazy(() => import('./TerminalView'));

/**
 * The sign-in terminal (hard rule 2: the vendor's own flow). Antigravity (ADR 0030): the same dialog runs
 * the user's own `agy`, which signs in with Google on its first run.
 *
 * Claude Code: Anthropic's own flow. "Sign in" in Settings › Claude Code,
 * on an account row or in the status bar opens this dialog, which runs the user's own `claude` (with
 * the account's CLAUDE_CONFIG_DIR) in an xterm. The user signs in there; oIDE passes the keys to the
 * pty and keeps nothing. Closing the dialog ends the terminal and re-checks the CLI.
 */
export function SignInDialog() {
  const group = useTerminals((s) => s.groups[SIGN_IN_GROUP]);
  const session = useTerminals((s) => (group?.active ? s.sessions[group.active] : undefined));
  if (!session) return null;

  const agy = session.provider === 'antigravity';
  const codex = session.provider === 'codex';
  const cli = agy ? 'agy' : codex ? 'codex' : 'claude';
  const close = () => {
    useTerminals.getState().close(session.key);
    if (agy) void useAgy.getState().detect(true);
    else if (codex) void useCodex.getState().detect(true);
    // An extra account has its own sign-in: closing its dialog says nothing about the CLI's own.
    else void useCli.getState().detect(!session.account || session.account === DEFAULT_ACCOUNT);
    void useAccounts.getState().refresh();
  };
  const exited = session.status === 'exited' || session.status === 'error';

  return (
    <Dialog
      open
      onClose={close}
      position="top"
      width={760}
      dismissOnScrim={false}
      showClose={false}
      // By touch the dialog is as high as the visible window, so the terminal gives way to the keyboard and its last line stays in view.
      className="touch:h-full"
      title={`Sign in to ${session.title}`}
      description={
        agy ? (
          <>This is the Antigravity CLI. Follow its steps to sign in with your Google account. oIDE never sees your credentials.</>
        ) : codex ? (
          <>This is the Codex CLI signing in (codex login). Follow its steps in your browser. oIDE never sees your credentials.</>
        ) : (
          <>
            This is the Claude Code CLI. If it does not ask you to sign in, type <code className="font-mono text-ink-2">/login</code>. oIDE never sees your credentials.
          </>
        )
      }
    >
      <div className="touch:h-full touch:flex touch:flex-col touch:pt-2 box-border">
        {/* Keys stay in the terminal: Esc and Tab belong to the CLI, not to the dialog. */}
        <div className="flex flex-col h-[440px] touch:h-auto touch:flex-1 touch:min-h-0 px-5 pt-3 pb-2 touch:p-0" onKeyDown={(e) => e.stopPropagation()}>
          <Suspense
            fallback={
              <div className="flex-1 grid place-items-center">
                <Spinner />
              </div>
            }
          >
            <TerminalView session={session} visible label={`Sign-in terminal for ${session.title}`} />
          </Suspense>
        </div>
        <div className="shrink-0 flex items-center gap-3 px-5 py-3 phone:px-4 phone:py-1.5 border-t border-line">
          <span className="flex-1 text-[12px] text-ink-3" role="status">
            {exited ? `${cli} has exited. You can close this window.` : agy ? 'When agy shows its prompt, you are signed in: type /exit or close this window.' : codex ? 'When codex says you are logged in, close this window.' : 'When claude says you are signed in, type /exit or close this window.'}
          </span>
          <Button variant={exited ? 'primary' : 'secondary'} onClick={close}>
            {exited ? 'Done' : 'Close'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
