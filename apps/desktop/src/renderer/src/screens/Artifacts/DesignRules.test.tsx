// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ArtifactMeta } from '@oide/protocol';
import { oide } from '../../lib/bridge';
import { setupMockApp } from '../SourceControl/testing';
import { DesignRulesBar } from './DesignRules';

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

  it('is not shown for other kinds', async () => {
    await setupMockApp();
    const { container } = render(<DesignRulesBar meta={await metaOf('art-manifest-rfc')} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
  });
});
