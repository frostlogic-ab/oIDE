// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubMedia } from '../../lib/mediaTestHelper';
import { projects } from '../../lib/mock/fixtures';
import { SCREENS } from '../../screens/registry';
import { useProjects } from '../../stores/projects';
import { useScope } from '../../stores/scope';
import { useUi } from '../../stores/ui';
import { Header } from './Header';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUi.getState().closeCommandBar();
});

describe('Header command-bar trigger', () => {
  it('shows the file-search trigger on Files and opens the command bar', () => {
    render(<Header def={SCREENS.files} />);
    const trigger = screen.getByRole('button', { name: /search files, run a command, or jump to a session/i });
    fireEvent.click(trigger);
    expect(useUi.getState().commandBar.open).toBe(true);
    expect(useUi.getState().commandBar.mode).toBe('commands');
  });

  it('keeps the agent wording on the Wall', () => {
    render(<Header def={SCREENS.wall} />);
    expect(screen.getByRole('button', { name: /spawn an agent, jump to a session, or run a command/i })).toBeTruthy();
  });

  it('shows no trigger on title screens that do not ask for one', () => {
    render(<Header def={SCREENS.settings} />);
    expect(screen.queryByRole('button', { name: /run a command/i })).toBeNull();
  });
});

describe('Header on a phone', () => {
  const NAMES = ['customer-portal-frontend', 'billing-and-invoicing-api', 'mobile-application-android', 'infrastructure-terraform', 'documentation-website'];
  beforeEach(() => {
    stubMedia({ phone: true, touch: true });
    useProjects.setState({ list: NAMES.map((name, i) => ({ ...projects[0]!, id: `p${i}`, name })), loaded: true });
    useScope.setState({ scope: 'all' });
  });
  afterEach(() => {
    useProjects.setState({ list: [], loaded: false });
    useScope.setState({ scope: 'all' });
  });

  it('the project scope is a select with every project, and choosing one sets the scope', () => {
    render(<Header def={SCREENS.files} />);
    const scope = screen.getByRole('combobox', { name: 'Project scope' }) as HTMLSelectElement;
    expect(within(scope).getAllByRole('option').map((o) => o.textContent)).toEqual(['All projects', ...NAMES]);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    fireEvent.change(scope, { target: { value: 'p3' } });
    expect(useScope.getState().scope).toBe('p3');
    expect(scope.value).toBe('p3');
  });

  it('the command bar is an icon button that keeps its name and shows no text or shortcut', () => {
    render(<Header def={SCREENS.wall} />);
    const trigger = screen.getByRole('button', { name: /spawn an agent, jump to a session, or run a command/i });
    expect(trigger.textContent).toBe('');
    fireEvent.click(trigger);
    expect(useUi.getState().commandBar.open).toBe(true);
  });

  it('has the segmented scope on a wide window', () => {
    stubMedia({});
    render(<Header def={SCREENS.files} />);
    expect(screen.queryByRole('combobox', { name: 'Project scope' })).toBeNull();
    expect(screen.getByRole('radiogroup', { name: 'Project scope' })).toBeTruthy();
  });
});
