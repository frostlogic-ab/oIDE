// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Settings, type OideBridge, type TelemetryStatus, type WhatsNew as WhatsNewData } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { useRouter } from '../stores/router';
import { useSettings } from '../stores/settings';
import { WHATS_NEW_DELAY_MS, WhatsNew } from './WhatsNew';

let whatsNew: WhatsNewData | null;
let consent: TelemetryStatus;
const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  if (command === 'app.whatsNew') return whatsNew;
  if (command === 'telemetry.status') return consent;
  return { ok: true };
});
const bridge: OideBridge = {
  invoke: invoke as unknown as OideBridge['invoke'],
  on: () => () => undefined,
  platform: 'win32',
};

const TWO: WhatsNewData = {
  version: '0.12.0',
  previousVersion: '0.10.0',
  truncated: false,
  changelogUrl: 'https://github.com/acme/oIDE/blob/main/CHANGELOG.md',
  releases: [
    { version: '0.12.0', date: '2026-12-01', markdown: '### Added\n\n* **focus:** a thing ([#140](https://github.com/acme/oIDE/issues/140))\n<img src=x onerror=alert(1)>' },
    { version: '0.11.0', date: '2026-11-30', markdown: '### Fixed\n\n* keep the PATH' },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
  installFallbackBridge(bridge);
  invoke.mockClear();
  whatsNew = structuredClone(TWO);
  consent = { available: true, usageAnalytics: false, errorReports: false, showPrompt: false };
  useSettings.setState({
    settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {}, privacy: {} }),
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function mount() {
  render(<WhatsNew />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(WHATS_NEW_DELAY_MS + 10);
  });
}

const seen = () => invoke.mock.calls.filter((c) => c[0] === 'app.whatsNewSeen').map((c) => c[1]);

describe("What's new after an update", () => {
  it('never shows over setup: it waits until the person leaves it', async () => {
    useRouter.getState().replace('setup', { step: 'how' });
    await mount();
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => useRouter.getState().replace('wall'));
    expect(screen.getByRole('dialog', { name: 'What’s new in oIDE 0.12.0' })).toBeTruthy();
    expect(seen()).toEqual([]);
  });

  it('shows every version since the last one, sanitised, with Got it focused', async () => {
    await mount();
    const dialog = screen.getByRole('dialog', { name: 'What’s new in oIDE 0.12.0' });
    expect(dialog.textContent).toMatch(/Everything since 0\.10\.0/);
    expect(screen.getByRole('region', { name: 'Version 0.12.0' }).textContent).toMatch(/a thing/);
    expect(screen.getByRole('region', { name: 'Version 0.11.0' }).textContent).toMatch(/keep the PATH/);
    expect(dialog.querySelector('img[onerror]')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Got it' }));
  });

  it('Got it closes it and tells main', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen()).toEqual([{ via: 'button' }]);
  });

  it('Esc dismisses it', async () => {
    await mount();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen()).toEqual([{ via: 'dismissed' }]);
  });

  it('links open in the system browser; Full changelog opens it and closes the dialog', async () => {
    await mount();
    fireEvent.click(screen.getByRole('link', { name: '#140' }));
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: 'https://github.com/acme/oIDE/issues/140' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Full changelog' }));
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: TWO.changelogUrl });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen()).toEqual([{ via: 'changelog' }]);
  });

  it('a single version has no per-version heading', async () => {
    whatsNew = { ...TWO, releases: [TWO.releases[0]!] };
    await mount();
    expect(screen.getByRole('dialog').textContent).not.toMatch(/Everything since/);
    expect(screen.getByRole('dialog').querySelector('.oide-whats-new-version')).toBeNull();
  });

  it('nothing to show, or the privacy question is up: stays closed and records nothing', async () => {
    whatsNew = null;
    await mount();
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();
    whatsNew = structuredClone(TWO);
    consent = { ...consent, showPrompt: true };
    await mount();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen()).toEqual([]);
  });
});
