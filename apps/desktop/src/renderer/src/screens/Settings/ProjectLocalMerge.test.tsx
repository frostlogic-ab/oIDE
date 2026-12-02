// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setupMockApp } from '../SourceControl/testing';
import { useLanding } from '../../stores/landing';
import { useProjects } from '../../stores/projects';
import { useSettings } from '../../stores/settings';
import { ProjectLocalMerge } from './ProjectLocalMerge';

afterEach(() => {
  cleanup();
  useLanding.setState({ status: { paused: false, projects: [] } });
});

describe('Settings › Projects › Merge Verified work into main on this machine', () => {
  it('is off by default; turning it on saves only this project, then offers "And push main", off', async () => {
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    const p = useProjects.getState().list[0]!;
    const view = render(<ProjectLocalMerge project={p} settings={useSettings.getState().settings!} />);
    const toggle = screen.getByRole('switch', { name: 'Merge Verified work into main on this machine' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('switch', { name: 'And push main' })).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { landing: { localMerge: { [p.id]: { on: true } } } } } }));
    await waitFor(() => expect(useSettings.getState().settings!.agents.landing.localMerge[p.id]?.on).toBe(true));
    view.rerender(<ProjectLocalMerge project={p} settings={useSettings.getState().settings!} />);
    const push = screen.getByRole('switch', { name: 'And push main' });
    expect(push.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(push);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { landing: { localMerge: { [p.id]: { push: true } } } } } }));
  });

  it('says why the queue holds', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    const p = useProjects.getState().list[0]!;
    const s = useSettings.getState().settings!;
    const on = { ...s, agents: { ...s.agents, landing: { ...s.agents.landing, localMerge: { [p.id]: { on: true, push: true } } } } };
    useLanding.setState({ status: { paused: false, projects: [{ projectId: p.id, push: true, queued: [], holding: 'main_behind' }] } });
    render(<ProjectLocalMerge project={p} settings={on} />);
    expect(screen.getByText('The queue is holding: main is behind its remote: pull first.')).toBeTruthy();
  });

  it('is not offered for an untrusted project', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    const p = useProjects.getState().list[0]!;
    render(<ProjectLocalMerge project={{ ...p, trusted: false }} settings={useSettings.getState().settings!} />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText(/Trust this project/)).toBeTruthy();
  });
});
