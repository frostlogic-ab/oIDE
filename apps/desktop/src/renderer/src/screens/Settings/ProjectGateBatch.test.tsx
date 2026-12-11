// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { gateBatchCap, gateBatchOf, type Project } from '@oide/protocol';
import { setupMockApp } from '../SourceControl/testing';
import { useProjects } from '../../stores/projects';
import { useSettings } from '../../stores/settings';
import { ProjectGateBatch } from './ProjectGateBatch';

afterEach(cleanup);

function Live({ project }: { project: Project }) {
  const settings = useSettings((s) => s.settings);
  return settings && <ProjectGateBatch project={project} settings={settings} />;
}
const select = () => screen.getByRole('combobox', { name: 'Check submitted work together' }) as HTMLSelectElement;

describe('Settings › Projects › Check submitted work together (ADR 0050)', () => {
  it('is Auto by default; a choice saves and reloads for this project only, and Off makes the gate run each submission alone', async () => {
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    const [p, other] = useProjects.getState().list as [Project, Project];
    const view = render(<Live project={p} />);
    expect(select().value).toBe('auto');
    expect([...select().options].map((o) => o.textContent)).toEqual(['Auto', 'Off', ...[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `Up to ${n}`)]);
    expect(screen.getByText(/^Auto checks up to 6 submissions in one run/)).toBeTruthy();

    fireEvent.change(select(), { target: { value: '1' } });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { verification: { gateBatch: { [p.id]: 1 } } } } }));
    await waitFor(() => expect(select().disabled).toBe(false));
    view.unmount();
    // Read back from main: still Off here, Auto elsewhere.
    await useSettings.getState().load();
    const again = render(<Live project={p} />);
    expect(select().selectedOptions[0]!.textContent).toBe('Off');
    // A cap of 1 is what the planner reads as "never batch" (gate-batch.test.ts: the next submits run alone).
    expect(gateBatchCap(gateBatchOf(useSettings.getState().settings!, p.id))).toBe(1);
    again.unmount();
    const elsewhere = render(<Live project={other} />);
    expect(select().value).toBe('auto');
    elsewhere.unmount();

    render(<Live project={p} />);
    fireEvent.change(select(), { target: { value: '4' } });
    await waitFor(() => expect(select().value).toBe('4'));
    await waitFor(() => expect(select().disabled).toBe(false));
    fireEvent.change(select(), { target: { value: 'auto' } });
    await waitFor(() => expect(gateBatchOf(useSettings.getState().settings!, p.id)).toBe('auto'));
  });
});
