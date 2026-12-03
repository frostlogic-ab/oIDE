// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setupMockApp } from '../SourceControl/testing';
import { useProjects } from '../../stores/projects';
import { useSettings } from '../../stores/settings';
import { ProjectAutoMerge, rulesLine } from './ProjectAutoMerge';

afterEach(cleanup);

describe('Settings › Projects › Ask the forge to merge verified pull requests', () => {
  it('is off by default; turning it on saves only this project, then shows the method and the base branch rules', async () => {
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    const p = useProjects.getState().list[0]!;
    const view = render(<ProjectAutoMerge project={p} settings={useSettings.getState().settings!} />);
    const toggle = screen.getByRole('switch', { name: 'Ask the forge to merge verified pull requests' }) as HTMLInputElement;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('radiogroup', { name: 'Merge method' })).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { landing: { autoMerge: { [p.id]: { on: true } } } } } }));
    view.rerender(<ProjectAutoMerge project={p} settings={useSettings.getState().settings!} />);
    expect(screen.getByRole('radiogroup', { name: 'Merge method' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Squash' }).getAttribute('aria-checked')).toBe('true');
    expect(await screen.findByText('main has 2 required checks and 1 required review: GitHub merges once they pass.')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('git.autoMergeGuard', { projectId: p.id, refresh: false });
  });

  it('is not offered for an untrusted project and reads no branch rules', async () => {
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    const p = useProjects.getState().list[0]!;
    render(<ProjectAutoMerge project={{ ...p, trusted: false }} settings={useSettings.getState().settings!} />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText(/Trust this project/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('git.autoMergeGuard', expect.anything());
  });

  it('says why oIDE does not ask on an unprotected base branch, or one whose rules it could not read', () => {
    const r = { base: 'main', requiredChecks: 0, requiredReviews: 0, checkedAt: 1 };
    expect(rulesLine({ ...r, state: 'unprotected' }, false)).toBe('main has no required checks: GitHub would merge at once. oIDE does not ask.');
    expect(rulesLine({ ...r, state: 'unprotected' }, true)).toMatch(/oIDE asks anyway/);
    // Said plainly; gh's own message is a details line under it.
    expect(rulesLine({ ...r, state: 'unknown', error: 'HTTP 403: Upgrade to GitHub Pro or make this repository public to enable this feature.' }, false)).toBe(
      "GitHub doesn't let oIDE read main's rules on this plan, so oIDE won't ask it to merge.",
    );
    expect(rulesLine({ ...r, state: 'unknown', error: 'HTTP 403' }, false)).toMatch(/^GitHub doesn't let oIDE read main's rules on this plan/);
    expect(rulesLine({ ...r, state: 'unknown', error: 'connection refused' }, false)).toBe("oIDE couldn't read main's rules, so oIDE won't ask it to merge.");
    expect(rulesLine({ ...r, state: 'unknown' }, true)).toMatch(/oIDE asks it to merge anyway/);
  });
});
