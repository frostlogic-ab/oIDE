// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NeedsPerson, ReviewComment } from '@oide/protocol';
import { setupMockApp } from '../SourceControl/testing';
import { useAgents } from '../../stores/agents';
import { SummaryPanel } from './SummaryPanel';

afterEach(cleanup);

const comment = (id: string, sent = false): ReviewComment => ({ id, agentId: 'a-webhook', path: 'src/x.ts', line: 1, side: 'new', body: `Note ${id}`, sent, createdAt: 1 });

describe('SummaryPanel send feedback', () => {
  it('goes back to "Send N comments" when comments are added after a send, and cannot resend nothing', async () => {
    await setupMockApp();
    const agent = useAgents.getState().byId['a-webhook']!;
    const send = vi.fn(async () => {});
    let add: () => void = () => {};
    function Harness() {
      const [comments, setComments] = useState<ReviewComment[]>([comment('c1')]);
      add = () => setComments((p) => [...p, comment(`c${p.length + 1}`)]);
      return (
        <SummaryPanel
          agent={agent}
          comments={comments}
          onSendFeedback={async () => {
            await send();
            setComments((p) => p.map((c) => ({ ...c, sent: true })));
          }}
          onJump={() => {}}
        />
      );
    }
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'Send 1 comment to agent' }));
    await waitFor(() => expect(screen.getByText('Feedback sent · agent is revising')).toBeTruthy());
    const idle = screen.getByRole('button', { name: 'Send feedback to agent' }) as HTMLButtonElement;
    expect(idle.disabled).toBe(true);
    fireEvent.click(idle);
    expect(send).toHaveBeenCalledTimes(1);

    act(() => add());
    const again = screen.getByRole('button', { name: 'Send 1 comment to agent' }) as HTMLButtonElement;
    expect(again.disabled).toBe(false);
    expect(screen.queryByText('Feedback sent · agent is revising')).toBeNull();
  });
});

describe('SummaryPanel: Needs a person', () => {
  const panel = async (needsPerson?: NeedsPerson, onJump = vi.fn()) => {
    await setupMockApp();
    const agent = { ...useAgents.getState().byId['a-webhook']!, ...(needsPerson ? { needsPerson } : {}) };
    render(<SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={onJump} />);
    return onJump;
  };

  it('shows no block when nothing matched', async () => {
    await panel();
    expect(screen.queryByText('Needs a person')).toBeNull();
  });

  it('lists each file with the pattern and where it comes from, scripts and "and N more"', async () => {
    const onJump = await panel({
      count: 9,
      submittedAt: 1,
      sample: [
        { path: '.github/workflows/ci.yml', pattern: '.github/workflows/**', source: 'built-in' },
        { path: 'src/auth/login.ts', pattern: 'src/auth/**', source: 'global' },
        { path: 'db/migrations/001.sql', pattern: 'db/migrations/**', source: 'project' },
        { path: 'package.json', pattern: 'package.json "scripts"', source: 'scripts' },
      ],
    });
    const block = screen.getByRole('region', { name: 'Needs a person' });
    expect(within(block).getByText('.github/workflows/ci.yml')).toBeTruthy();
    expect(within(block).getByText('matches .github/workflows/** (built in)')).toBeTruthy();
    expect(within(block).getByText('matches src/auth/** (your settings)')).toBeTruthy();
    expect(within(block).getByText("matches db/migrations/** (this project's .oide/config.json)")).toBeTruthy();
    expect(within(block).getByText('changes the scripts of package.json (the checks run them)')).toBeTruthy();
    expect(within(block).getByText('and 5 more')).toBeTruthy();
    expect(block.textContent).toMatch(/never marked Verified and is never opened or merged on its own/);
    fireEvent.click(within(block).getByRole('button', { name: 'src/auth/login.ts' }));
    expect(onJump).toHaveBeenCalledWith('src/auth/login.ts');
  });

  it('says the changes could not be checked when the check itself failed', async () => {
    await panel({ count: 1, submittedAt: 1, sample: [{ path: '', pattern: 'unusual path', source: 'unreadable' }] });
    const block = screen.getByRole('region', { name: 'Needs a person' });
    expect(within(block).getByText('the changes could not be checked')).toBeTruthy();
    expect(within(block).queryByText(/and \d+ more/)).toBeNull();
  });
});
