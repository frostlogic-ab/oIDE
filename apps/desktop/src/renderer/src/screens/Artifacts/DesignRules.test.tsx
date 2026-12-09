// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ArtifactMeta } from '@oide/protocol';
import { oide } from '../../lib/bridge';
import { setupMockApp } from '../SourceControl/testing';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { DesignRulesBar, designRulesOpener } from './DesignRules';

afterEach(cleanup);

const metaOf = async (id: string): Promise<ArtifactMeta> => (await oide.invoke('artifacts.get', { id })).meta;

describe('Agent panel › Design rules', () => {
  it("shows the project default, turns it off with None, and picks a project file from the picker", async () => {
    const { invoke } = await setupMockApp();
    // The mock's oide project defaults to docs/wiki/pages/design-system.md.
    const { rerender } = render(<DesignRulesBar meta={await metaOf('art-main-v2')} />);
    const bar = await screen.findByRole('group', { name: 'Design rules' });
    await within(bar).findByText('Follows design-system.md');
    expect(within(bar).getByText('· default')).toBeTruthy();

    fireEvent.click(within(bar).getByRole('button', { name: 'No design rules for this design' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.setDesignRules', { id: 'art-main-v2', rules: { source: 'none' } }));
    rerender(<DesignRulesBar meta={await metaOf('art-main-v2')} />);
    await within(bar).findByText('No design rules');
    expect(within(bar).getByText('· default off')).toBeTruthy();

    fireEvent.click(within(bar).getByRole('button', { name: 'Change design rules' }));
    const dialog = await screen.findByRole('dialog');
    // The project's Markdown files and the docs are offered; None is the current choice.
    expect(within(dialog).getByRole('button', { name: /^None/ }).getAttribute('aria-pressed')).toBe('true');
    await within(dialog).findByRole('button', { name: /Extension manifest RFC/ });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Filter' }), { target: { value: 'artifacts' } });
    fireEvent.click(await within(dialog).findByRole('button', { name: /docs\/wiki\/pages\/artifacts\.md/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.setDesignRules', { id: 'art-main-v2', rules: { source: 'project_file', path: 'docs/wiki/pages/artifacts.md' } }));
    await within(bar).findByText('Follows artifacts.md');
    expect(within(bar).queryByText(/default/)).toBeNull();
  });

  it('Write them from the project…: creates the doc, starts its agent and makes it the default this design follows', async () => {
    const { invoke } = await setupMockApp();
    render(<DesignRulesBar meta={await metaOf('art-main-v2')} />);
    const bar = await screen.findByRole('group', { name: 'Design rules' });
    await within(bar).findByText('Follows design-system.md');
    fireEvent.click(within(bar).getByRole('button', { name: 'Change design rules' }));
    const dialog = await screen.findByRole('dialog');
    const write = await within(dialog).findByRole('button', { name: /Write them from the project/ });
    await waitFor(() => expect((write as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(write);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.writeDesignRules', { projectId: 'oide', designId: 'art-main-v2' }));
    // The design now follows the new doc as the project default (main's tests cover the agent and its goal).
    await within(bar).findByText('Follows Design rules');
    expect(within(bar).getByText('· default')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Write them from the project… is disabled with the reason when the design has no project', async () => {
    await setupMockApp();
    const { projectId: _p, ...meta } = await metaOf('art-main-v2');
    void _p;
    render(<DesignRulesBar meta={meta} />);
    const bar = await screen.findByRole('group', { name: 'Design rules' });
    fireEvent.click(await within(bar).findByRole('button', { name: 'Change design rules' }));
    const dialog = await screen.findByRole('dialog');
    const write = await within(dialog).findByRole('button', { name: /Write them from the project/ });
    expect((write as HTMLButtonElement).disabled).toBe(true);
    expect(write.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(write.getAttribute('aria-describedby')!)?.textContent).toMatch(/belongs to no project/);
  });

  it('the chip opens the rules: a project file in Files, a doc in Artifacts', async () => {
    await setupMockApp();
    const project = useProjects.getState().list.find((p) => p.id === 'oide')!;
    render(<DesignRulesBar meta={await metaOf('art-main-v2')} />);
    const bar = await screen.findByRole('group', { name: 'Design rules' });
    // The mock's oide project defaults to docs/wiki/pages/design-system.md.
    fireEvent.click(await within(bar).findByRole('button', { name: 'Follows design-system.md (default): open design-system.md' }));
    expect(useRouter.getState().route).toEqual({ screen: 'files', params: { root: project.path, path: 'docs/wiki/pages/design-system.md' } });

    const open = designRulesOpener({ source: 'artifact', artifactId: 'art-manifest-rfc' }, undefined);
    open!();
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-manifest-rfc', open: true } });
    // A project file of a design with no project has nothing to open.
    expect(designRulesOpener({ source: 'project_file', path: 'README.md' }, undefined)).toBeUndefined();
  });

  it("Can't read …: the reason is visible text with a way to choose other rules, and the chip is not a link", async () => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(async (command: string, input: unknown) =>
      command === 'artifacts.designRules'
        ? { hasProject: true, own: { source: 'artifact', artifactId: 'gone' }, effective: { rules: { source: 'artifact', artifactId: 'gone' }, projectDefault: false, label: 'a deleted doc', problem: 'The doc these rules came from was deleted.' } }
        : (real as (c: string, i: unknown) => Promise<unknown>)(command, input),
    );
    render(<DesignRulesBar meta={await metaOf('art-main-v2')} />);
    const bar = await screen.findByRole('group', { name: 'Design rules' });
    await within(bar).findByText("Can't read a deleted doc");
    expect(within(bar).getByText(/The doc these rules came from was deleted\./)).toBeTruthy();
    expect(within(bar).queryByRole('button', { name: /open a deleted doc/ })).toBeNull();
    fireEvent.click(within(bar).getByRole('button', { name: 'Choose other rules…' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('is not shown for other kinds', async () => {
    await setupMockApp();
    const { container } = render(<DesignRulesBar meta={await metaOf('art-manifest-rfc')} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
  });
});
