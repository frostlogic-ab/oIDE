// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Settings } from '@oide/protocol';
import { useSettings } from '../../stores/settings';
import { SECTIONS } from './index';
import { OrchestratorSection } from './OrchestratorSection';

afterEach(cleanup);

describe('Settings › Orchestrator: Tell me when agents finish or need me', () => {
  it('is on by default, and turning it off saves orchestrator.announceEvents', () => {
    const update = vi.fn(async () => null);
    useSettings.setState({ update } as never);
    render(<OrchestratorSection settings={Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} })} />);
    const toggle = screen.getByRole('switch', { name: 'Tell me when agents finish or need me' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(update).toHaveBeenCalledWith({ orchestrator: { announceEvents: false } });
  });

  it('has its own section under Work, found by searching for it', () => {
    const s = SECTIONS.find((x) => x.id === 'orchestrator');
    expect(s).toMatchObject({ label: 'Orchestrator', group: 'work' });
    expect(s!.keywords).toContain('tell me when agents finish');
  });
});
