import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { MIN_GIT, type DiagnosticCheck } from '@oide/protocol';
import { Badge, Button } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { openGitDownload } from '../../../lib/gitDownload';
import { isWebMode } from '../../../lib/web/bridge';
import { Row, Sec } from '../../Settings/ui';

interface Found {
  git: DiagnosticCheck | undefined;
  gh: DiagnosticCheck | undefined;
  /** gh is signed in; undefined when main could not say. */
  signedIn: boolean | undefined;
}

/** What a row says, and whether there is nothing left to do. */
interface State {
  ready?: string;
  text: ReactNode;
}

const Code = ({ children }: { children: string }) => <span className="font-mono text-[12px] text-ink-2">{children}</span>;

/** The value of a check is `<version> · <path>`, or "Not found" (`main/reliability/diagnostics.ts`). */
const missing = (check: DiagnosticCheck) => check.value === 'Not found';

function gitState(git: DiagnosticCheck, computer: string): State {
  if (missing(git)) return { text: `oIDE needs git, and it is not installed on ${computer}. Install it, then check again.` };
  const version = git.value.split(' · ')[0]!;
  if (git.status === 'ok') return { ready: 'Found', text: `Version ${version}. Every agent works in its own git worktree.` };
  const needs = `oIDE needs ${MIN_GIT[0]}.${MIN_GIT[1]} or newer. Install a newer git on ${computer}, then check again.`;
  return { text: /^\d/.test(version) ? `Version ${version} is too old: ${needs}` : `oIDE could not read its version. ${needs}` };
}

function ghState({ gh, signedIn }: Found, pullRequests: boolean, terminal: string): State {
  const why = pullRequests ? 'You chose pull requests, and oIDE opens them with it.' : 'Optional: opening pull requests needs it.';
  if (signedIn) return { ready: 'Ready', text: 'Signed in. oIDE opens pull requests with it.' };
  if (!gh || missing(gh))
    return {
      text: (
        <>
          Not found. {why} Install gh and run <Code>gh auth login</Code> in {terminal}.
        </>
      ),
    };
  if (signedIn === undefined) return { text: `Found, but oIDE could not ask it whether you are signed in. ${why}` };
  return {
    text: (
      <>
        Found, but not signed in. {why} Run <Code>gh auth login</Code> in {terminal}, then check again.
      </>
    ),
  };
}

/** git and the GitHub CLI: found, usable, and what to do when not. `pullRequests`: the person chose them in step 1. */
export function ComputerTools({ pullRequests }: { pullRequests: boolean }) {
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      const { checks } = await oide.invoke('app.diagnostics', undefined);
      // Diagnostics finds gh, also one installed while oIDE runs; only then can it be asked for its sign-in.
      const signedIn = await oide.invoke('git.prAvailable', { refresh: true }).then(
        (r) => r.available,
        () => undefined,
      );
      setFound({ git: checks.find((c) => c.id === 'git'), gh: checks.find((c) => c.id === 'gh'), signedIn });
      setError(null);
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setChecking(false);
    }
  }, []);
  useEffect(() => void check(), [check]);

  const web = isWebMode();
  const computer = web ? 'the computer oIDE’s server runs on' : 'this computer';
  const terminal = web ? `a terminal on ${computer}` : 'a terminal';
  const waiting: State = { text: error ? `Could not check: ${error}` : 'Checking…' };
  const git = !error && found?.git ? gitState(found.git, computer) : waiting;
  const gh = !error && found ? ghState(found, pullRequests, terminal) : waiting;

  const again = (name: string) => (
    <Button aria-label={`${checking ? 'Checking…' : 'Check again'} (${name})`} disabled={checking} onClick={() => void check()}>
      {checking ? 'Checking…' : 'Check again'}
    </Button>
  );
  const ready = (label: string) => (
    <Badge tone="ok" icon="check">
      {label}
    </Badge>
  );

  return (
    <>
      <Sec className="mt-6">{web ? 'Also on the server’s computer' : 'Also on this computer'}</Sec>
      <Row title="git" desc={git.text}>
        {() =>
          git.ready ? (
            ready(git.ready)
          ) : (
            <span className="flex gap-2 flex-wrap">
              {!error && found?.git && (
                <Button variant="primary" onClick={openGitDownload}>
                  Download git
                </Button>
              )}
              {again('git')}
            </span>
          )
        }
      </Row>
      <Row title="GitHub CLI (gh)" desc={gh.text}>
        {() => (gh.ready ? ready(gh.ready) : again('gh'))}
      </Row>
    </>
  );
}
