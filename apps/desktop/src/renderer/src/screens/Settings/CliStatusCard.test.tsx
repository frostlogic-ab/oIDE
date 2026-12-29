// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Settings, TESTED_AGY_RANGE, TESTED_CLI_RANGE, TESTED_CODEX_RANGE, type AgentProvider, type CliInfo, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useAgy } from '../../stores/agy';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { useRouter } from '../../stores/router';
import { useTerminals } from '../../stores/terminals';
import { CliStatusCard } from './CliStatusCard';

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  throw new Error(`[not_implemented] ${command}`);
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'linux' };
const settings = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} });

interface Cli {
  provider: AgentProvider;
  /** The CLI's name in the titles of a found CLI. */
  found: string;
  missing: string;
  looking: string;
  /** Detection answered without a CLI: only Claude Code's says "unknown". */
  noAnswer: string;
  install: string;
  label: string;
  path: string;
  version: string;
  tested: { min: string; max: string };
  /** Sign in is there while the CLI is found but not known to be signed out. */
  signInWhenFound: boolean;
  /** "Signed-in state is known once an agent starts" while the version is not tested, and while not checked. */
  hint: { untested: boolean; unchecked: boolean };
  section: string;
}

const CLIS: Cli[] = [
  {
    provider: 'claude',
    found: 'CLI',
    missing: 'Claude Code CLI not found',
    looking: 'Looking for the CLI…',
    noAnswer: 'CLI status unknown',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    label: 'Claude Code',
    path: '/bin/claude',
    version: '2.1.325',
    tested: TESTED_CLI_RANGE,
    signInWhenFound: false,
    hint: { untested: false, unchecked: true },
    section: 'cli',
  },
  {
    provider: 'antigravity',
    found: 'Antigravity CLI',
    missing: 'Antigravity CLI not found',
    looking: 'Looking for the Antigravity CLI…',
    noAnswer: 'Antigravity CLI not found',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    label: 'Antigravity',
    path: '/bin/agy',
    version: '1.5.20',
    tested: TESTED_AGY_RANGE,
    signInWhenFound: true,
    hint: { untested: true, unchecked: true },
    section: 'antigravity',
  },
  {
    provider: 'codex',
    found: 'Codex CLI',
    missing: 'Codex CLI not found',
    looking: 'Looking for the Codex CLI…',
    noAnswer: 'Codex CLI not found',
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    label: 'Codex',
    path: '/bin/codex',
    version: '0.172.0',
    tested: TESTED_CODEX_RANGE,
    signInWhenFound: true,
    hint: { untested: false, unchecked: false },
    section: 'codex',
  },
];

const stores = { claude: useCli, antigravity: useAgy, codex: useCodex };
const detect = vi.fn(async () => undefined);
const HINT = /Signed-in state is known once an agent starts/;
const card = () => screen.getByRole('status');
const button = (name: string) => screen.queryByRole('button', { name });

beforeEach(() => {
  installFallbackBridge(bridge);
  detect.mockClear();
  // Only the CLI under test has an answer, so a card that reads another CLI's store fails.
  for (const store of Object.values(stores)) act(() => store.setState({ info: null, detected: false, checking: false, detect }));
});
afterEach(() => cleanup());

describe.each(CLIS)('CliStatusCard: $provider', (cli) => {
  const info = (over: Partial<CliInfo> = {}): CliInfo => ({ provider: cli.provider, found: true, path: cli.path, version: cli.version, inTestedRange: true, signedIn: 'yes', features: {}, ...over });
  const set = (state: { info?: CliInfo | null; detected?: boolean; checking?: boolean }) => act(() => stores[cli.provider].setState({ detected: true, ...state }));
  /** Outside Settings the title of Claude Code's card names it as well. */
  const named = `${cli.label === 'Claude Code' ? 'Claude Code ' : ''}${cli.found}`;
  const missing = info({ found: false, path: undefined, version: undefined, inTestedRange: false, signedIn: 'unknown' });
  const show = (place?: 'settings' | 'notice', from = settings) => render(<CliStatusCard provider={cli.provider} settings={from} {...(place ? { place } : {})} />);

  it('missing: red, how to install it, Check again and no Sign in', () => {
    set({ info: missing });
    show();
    expect(screen.getByText(cli.missing)).toBeTruthy();
    expect(card().className).toContain('border-bad-line');
    expect(screen.getByText(cli.install)).toBeTruthy();
    expect(screen.getByRole('link', { name: `${cli.label} install instructions` })).toBeTruthy();
    expect(screen.queryByText(/ · unknown version/)).toBeNull();
    expect(button('Sign in')).toBeNull();
    fireEvent.click(button('Check again')!);
    expect(detect).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('missing in Settings: names the path field below, without a Set path button', () => {
    set({ info: missing });
    show();
    expect(screen.getByText(/Set its path below/)).toBeTruthy();
    expect(button('Set path')).toBeNull();
  });

  it('missing elsewhere: Set path opens the CLI’s section in Settings', () => {
    act(() => useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] }));
    set({ info: missing });
    show('notice');
    expect(screen.getByText(/Choose Set path\./)).toBeTruthy();
    expect(screen.queryByText(/below/)).toBeNull();
    fireEvent.click(button('Set path')!);
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: cli.section } });
  });

  it('missing with a CLI path set: says that oIDE looks only there', () => {
    set({ info: missing });
    show('notice', { ...settings, [cli.provider]: { ...settings[cli.provider], cliPath: '/old/cli' } });
    expect(screen.getByText('/old/cli')).toBeTruthy();
    expect(screen.getByText(/Choose Set path to change or clear it/)).toBeTruthy();
  });

  it('not signed in: amber, with Sign in opening the CLI’s own sign-in', () => {
    // Signed out goes before an untested version.
    set({ info: info({ signedIn: 'no', inTestedRange: false }) });
    show();
    expect(screen.getByText(`${cli.found} found, not signed in`)).toBeTruthy();
    expect(card().className).toContain('border-warn-line');
    expect(button('Set path')).toBeNull();
    expect(button('Sign in')!.className).toContain('bg-accent');
    fireEvent.click(button('Sign in')!);
    const { groups, sessions } = useTerminals.getState();
    const session = sessions[groups.signin!.active!]!;
    expect(session.kind).toBe('signin');
    expect(session.provider).toBe(cli.provider === 'claude' ? undefined : cli.provider);
    expect(session.account).toBeUndefined();
  });

  it('untested: says so, with the version found and the versions tested', () => {
    set({ info: info({ inTestedRange: false, signedIn: 'unknown' }) });
    show();
    expect(screen.getByText(`${cli.found} found, version not tested with oIDE`)).toBeTruthy();
    expect(card().className).toContain('border-ok-line');
    expect(screen.getByText(`${cli.path} · ${cli.version}`)).toBeTruthy();
    expect(card().textContent).toContain(`Tested with ${cli.tested.min} – ${cli.tested.max}`);
    expect(HINT.test(card().textContent!)).toBe(cli.hint.untested);
    expect(Boolean(button('Sign in'))).toBe(cli.signInWhenFound);
  });

  it('not checked: neutral, and a running check says so', () => {
    set({ info: info({ signedIn: 'unknown' }) });
    show();
    expect(screen.getByText(`${cli.found} found, sign-in not checked`)).toBeTruthy();
    expect(card().className).not.toMatch(/border-(ok|warn|bad)-line/);
    expect(HINT.test(card().textContent!)).toBe(cli.hint.unchecked);
    expect(Boolean(button('Sign in'))).toBe(cli.signInWhenFound);
    set({ checking: true });
    expect(screen.getByText(`${cli.found} found, checking sign-in…`)).toBeTruthy();
    expect((button('Checking…') as HTMLButtonElement).disabled).toBe(true);
  });

  it('signed in: green, with path and version', () => {
    set({ info: info() });
    show();
    expect(screen.getByText(`${cli.found} found and signed in`)).toBeTruthy();
    expect(card().className).toContain('border-ok-line');
    expect(screen.getByText(`${cli.path} · ${cli.version}`)).toBeTruthy();
    expect(HINT.test(card().textContent!)).toBe(false);
    expect(screen.queryByText(cli.install)).toBeNull();
    expect(Boolean(button('Sign in'))).toBe(cli.signInWhenFound);
  });

  it('before and without an answer from detection', () => {
    set({ info: null, detected: false });
    show();
    expect(screen.getByText(cli.looking)).toBeTruthy();
    expect(card().className).toContain('border-warn-line');
    set({ info: null });
    expect(screen.getByText(cli.noAnswer)).toBeTruthy();
  });

  it('not checked elsewhere: says that a CLI that works in the terminal is signed in, with Sign in', () => {
    set({ info: info({ signedIn: 'unknown' }) });
    show('notice');
    expect(screen.getByText(`${named} found, sign-in not checked`)).toBeTruthy();
    expect(card().textContent).toMatch(/already works in your terminal, you are signed in and can go on/);
    expect(HINT.test(card().textContent!)).toBe(false);
    expect(button('Sign in')).toBeTruthy();
  });

  it('elsewhere: neutral with a coloured dot, and Sign in until it is signed in', () => {
    set({ info: info({ signedIn: 'no' }) });
    show('notice');
    expect(screen.getByText(`${named} found, not signed in`)).toBeTruthy();
    expect(card().className).not.toMatch(/border-(ok|warn|bad)-line/);
    expect(card().querySelector('.bg-warn')).toBeTruthy();
    expect(button('Sign in')!.className).toContain('bg-accent');
    expect(card().textContent).not.toContain('Tested with');
    set({ info: info() });
    expect(card().querySelector('.bg-ok')).toBeTruthy();
    expect(button('Sign in')).toBeNull();
    set({ info: info({ inTestedRange: false }) });
    expect(card().textContent).toContain(`Tested with ${cli.tested.min}`);
  });

  it('with an account list: inside the card, outside its status, and without a Sign in of the card', () => {
    set({ info: info({ signedIn: 'no' }) });
    render(<CliStatusCard provider={cli.provider} settings={settings} place="notice" accounts={<span>Two accounts</span>} />);
    const list = screen.getByText('Two accounts');
    expect(card().contains(list)).toBe(false);
    expect(card().parentElement!.contains(list)).toBe(true);
    expect(card().parentElement!.className).toContain('border-line-2');
    expect(card().className).not.toContain('border');
    expect(button('Sign in')).toBeNull();
    expect(button('Check again')).toBeTruthy();
    expect(card().textContent).not.toContain('you are signed in');
    // Not checked is explained here too.
    set({ info: info({ signedIn: 'unknown' }) });
    expect(card().textContent).toMatch(/already works in your terminal, you are signed in and can go on/);
    expect(button('Sign in')).toBeNull();
  });

  it('draws its children inside the card', () => {
    set({ info: info() });
    render(
      <CliStatusCard provider={cli.provider} settings={settings}>
        <span>30 days: 12% used</span>
      </CliStatusCard>,
    );
    expect(card().contains(screen.getByText('30 days: 12% used'))).toBe(true);
  });
});
