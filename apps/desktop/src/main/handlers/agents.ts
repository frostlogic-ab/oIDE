import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { confirmNative, safeDialogText } from '../security/confirm.js';
import type { Services } from '../services/index.js';
import { isClosedColumn } from '../services/board-follow.js';
import { CardChangeError } from '../services/card-changes.js';
import { readAgentImage, READ_TOOLS, readToolPath } from '../services/read-image.js';

const OK = { ok: true as const };

/** The agent `agents.deletePermanently` is about, live or stored; no title when nobody knows the id. */
function deletable(s: Services, agentId: string) {
  const live = s.agents.supervisor.get(agentId);
  const rec = live ? undefined : s.store.agents.get(agentId);
  return { live, rec, title: live?.title ?? rec?.summary?.title ?? rec?.title };
}

/** `agents.deletePermanently` opens its dialog for this call: always, for an agent it knows. */
export const deleteAsks = (s: Services, { agentId }: { agentId: string }): boolean => !!deletable(s, agentId).title;

/** agents.* */
export function registerAgentHandlers(router: IpcRouter, s: Services, ctx: MainContext): void {
  const a = s.agents;
  router.register('agents.list', () => a.list());
  router.register('agents.spawn', (spec) => a.spawn(spec));
  // Attachments are checked (picked/dropped paths only, sizes, image bytes) and files copied into the agent's folder.
  router.register('agents.send', async ({ agentId, message }) => {
    a.require(agentId);
    // A message from the user takes over from the verification gate (ADR 0036): before the send, so
    // the gate never reads the agent starting to work as its own send-back.
    s.verification.noteUserAction(agentId);
    // From the window: the person's own message (it may continue an agent over its budget per card).
    await a.send(agentId, message, { byPerson: true });
    return OK;
  });
  // Accepted only for the exact pending request id of this agent (else not_found).
  router.register('agents.answerPermission', async ({ agentId, answer }) => {
    await a.answerPermission(agentId, answer);
    return OK;
  });
  // From the next turn: an idle process restarts with --resume and the new flags; a working turn finishes first.
  router.register('agents.setModel', async ({ agentId, model, effort }) => {
    await a.setModel(agentId, model, effort);
    return OK;
  });
  router.register('agents.setMode', async ({ agentId, mode }) => {
    await a.setMode(agentId, mode);
    return OK;
  });
  router.register('agents.stop', async ({ agentId }) => {
    a.require(agentId);
    s.verification.noteUserAction(agentId);
    await a.supervisor.stop(agentId);
    return OK;
  });
  // The board's "Stop the agent working on this card?" (kanban-boards.md › Board changes reach the agent):
  // only for a card that is closed (in a done column that is not the merged one, the agent still linked)
  // or gone from the board. The worktree stays; the Wall says why it stopped.
  router.register('agents.stopForCard', async ({ agentId, boardId, cardId, cardTitle }) => {
    const agent = a.require(agentId);
    let board;
    try {
      board = (await s.artifacts.readBoard(boardId)).board;
    } catch {
      throw new IpcError('The board could not be read.', 'not_found');
    }
    const card = board.cards.find((c) => c.id === cardId);
    if (card && (!card.agents.includes(agentId) || !isClosedColumn(board, card.column))) throw new IpcError('The card is open again, so the agent was not stopped.', 'conflict');
    const stoppedFor = card
      ? { reason: 'card-closed' as const, cardTitle: card.title.slice(0, 500), column: (board.columns.find((c) => c.id === card.column)?.name ?? '').slice(0, 200), at: Date.now() }
      : { reason: 'card-deleted' as const, cardTitle: (cardTitle ?? '').slice(0, 500), at: Date.now() };
    s.verification.noteUserAction(agentId);
    a.supervisor.setStoppedFor(agentId, stoppedFor);
    await a.supervisor.stop(agentId);
    ctx.telemetry?.service.track('board_change_reached_agent', { kind: 'stopped', autopilot: !!agent.autopilot });
    return OK;
  });
  // Send the changes: main builds the message from the card (only the person's own edits are sent).
  router.register('agents.sendCardChanges', async ({ agentId }) => {
    const agent = a.require(agentId);
    s.verification.noteUserAction(agentId);
    try {
      await s.cardChanges.send(agentId);
    } catch (err) {
      if (err instanceof CardChangeError) throw new IpcError(err.message, 'conflict');
      throw err;
    }
    ctx.telemetry?.service.track('board_change_reached_agent', { kind: 'changes_sent', autopilot: !!agent.autopilot });
    return OK;
  });
  router.register('agents.pause', async ({ agentId }) => {
    a.require(agentId);
    s.verification.noteUserAction(agentId);
    await a.supervisor.pause(agentId);
    return OK;
  });
  router.register('agents.resume', async ({ agentId }) => {
    await a.resume(agentId, { byPerson: true });
    return OK;
  });
  router.register('agents.compact', ({ agentId }) => {
    a.require(agentId);
    a.supervisor.compact(agentId);
    return OK;
  });
  router.register('agents.remove', async ({ agentId, deleteWorktree }) => {
    await a.remove(agentId, deleteWorktree);
    return OK;
  });
  // Archived agents (Wall › Archived, Focus read-only).
  router.register('agents.rename', ({ agentId, title }) => a.rename(agentId, title));
  router.register('agents.goal', ({ agentId }) => a.goal(agentId));
  // Only while it waits in the queue and never launched; refused (`conflict`) once it starts.
  router.register('agents.setGoal', ({ agentId, goal }) => a.setGoal(agentId, goal));
  router.register('agents.archive', ({ agentId }) => a.archive(agentId));
  router.register('agents.unarchive', ({ agentId }) => a.unarchive(agentId));
  router.register('agents.listArchived', (input) => a.listArchived(input));
  router.register('agents.getArchived', ({ agentId }) => a.getArchived(agentId));
  // A renderer-side confirm proves nothing: main asks natively, Cancel is the default.
  router.register('agents.deletePermanently', async ({ agentId }) => {
    const { live, rec, title } = deletable(s, agentId);
    if (!title) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    // An artifact's conversation (Agent panel › History) has no worktree or commits: say what it loses.
    const conversation = Boolean(live?.artifactId ?? rec?.summary?.artifactId);
    const ok = await confirmNative(
      ctx,
      conversation
        ? {
            title: 'Delete conversation permanently',
            message: `Delete this conversation permanently? "${safeDialogText(title, { max: 80 })}"`,
            detail: "Its transcript is deleted from oIDE and it leaves the artifact's History. This cannot be undone. The versions it wrote stay in the artifact.",
            confirmLabel: 'Delete permanently',
            danger: true,
          }
        : {
            title: 'Delete agent permanently',
            message: `Delete "${safeDialogText(title, { max: 80 })}" permanently?`,
            detail: 'Its transcript and history are deleted from oIDE, and its worktree folder too if it still exists. This cannot be undone. Commits already merged stay in your project.',
            confirmLabel: 'Delete permanently',
            danger: true,
          },
    );
    if (!ok) return { deleted: false };
    await a.deletePermanently(agentId);
    return { deleted: true };
  });
  router.register('agents.events', ({ agentId, beforeSeq, limit }) => {
    if (!a.supervisor.get(agentId) && !s.store.agents.get(agentId)) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    return a.events(agentId, beforeSeq, limit);
  });
  // A screenshot of the agent's own (capture_page, artifact_capture; ADR 0041) for its transcript: read
  // from that agent's evidence folder only, checked as a PNG. Archived agents have no folder left.
  router.register('agents.capture', async ({ agentId, id }) => {
    if (!a.supervisor.get(agentId) && !s.store.agents.get(agentId)) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    const shot = await s.capture.read(agentId, id);
    if (!shot) throw new IpcError('This screenshot is no longer available.', 'not_found');
    return { mediaType: 'image/png' as const, dataBase64: shot.png.toString('base64'), width: shot.width, height: shot.height };
  });
  // The image an agent read (Read / read_file), under that line in Focus: the path is the one in this
  // agent's own stored call, sent only from inside its working folder and only as image bytes (≤ 10 MB).
  router.register('agents.readImage', async ({ agentId, toolUseId }) => {
    const live = a.supervisor.get(agentId);
    const rec = live ? undefined : s.store.agents.get(agentId);
    if (!live && !rec) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    const folder = live?.worktreePath ?? rec?.worktreePath ?? rec?.summary?.worktreePath;
    const call = s.store.events.toolUse(agentId, toolUseId);
    const path = call && READ_TOOLS.has(call.name) ? readToolPath(call.input) : undefined;
    if (!path) throw new IpcError('This agent made no such Read call.', 'not_found');
    if (!folder) throw new IpcError('This image is no longer available.', 'not_found');
    return readAgentImage(folder, path);
  });
  router.register('agents.stopSubagent', ({ agentId, subagentId }) => {
    a.require(agentId);
    if (!a.supervisor.stopSubagent(agentId, subagentId)) throw new IpcError(`Unknown or finished subagent ${subagentId}`, 'not_found');
    return OK;
  });
  // One command the agent left running, not the agent (ADR 0054). A stop that did not take answers `outcome: failed`.
  router.register('agents.stopBackgroundCommand', async ({ agentId, commandId }) => {
    a.require(agentId);
    const r = await a.supervisor.stopBackgroundCommand(agentId, commandId);
    if (!r) throw new IpcError(`Unknown or finished background command ${commandId}`, 'not_found');
    return { ok: true as const, outcome: r.outcome, cli: r.provider, ranForMs: r.ranForMs, ...(r.message ? { message: r.message.slice(0, 2000) } : {}) };
  });
}
