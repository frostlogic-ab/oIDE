import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** @param {import('@oide/extension-api').ExtensionContext} ctx */
export async function activate(ctx) {
  ctx.log.info('activated by', ctx.activationEvent);
  ctx.subscriptions.push(
    ctx.commands.register('sample.echo', async (...args) => {
      const token = await ctx.settings.get('sample.token');
      const agents = await ctx.agents.list();
      return { args, token, agents: agents.map((a) => a.id), ext: ctx.extension.name };
    }),
    ctx.commands.register('sample.crash', () => {
      setTimeout(() => process.exit(7), 10);
      return 'bye';
    }),
    ctx.commands.register('sample.state', async (state) => {
      await ctx.menus.setProjectState('p1', state);
      return 'set';
    }),
    ctx.commands.register('sample.lazy', async () => {
      await ctx.panels.open('sample.panel', { agentId: 'a1' });
      return 'opened';
    }),
    ctx.commands.register('sample.projects', () => ctx.projects.list()),
    // Reports what the listeners get to the panel, where the test reads it.
    ctx.commands.register('sample.watch', async () => {
      ctx.projects.onChange((value) => void ctx.panels.postMessage('sample.panel', { kind: 'projects', value }));
      ctx.projects.onFilesChanged((value) => void ctx.panels.postMessage('sample.panel', { kind: 'files', value }));
      await ctx.projects.list();
    }),
    ctx.commands.register('sample.store', (text) => {
      const file = join(ctx.extension.storagePath, 'note.txt');
      writeFileSync(file, String(text));
      return file;
    }),
    ctx.commands.register('sample.confirm', async (options, then) => {
      const ok = await ctx.ui.confirm(options);
      if (then === 'hang') await new Promise(() => undefined);
      return { ok };
    }),
    ctx.commands.register('sample.open', async (url) => {
      await ctx.ui.openExternal(url);
      return 'opened';
    }),
    ctx.commands.register('sample.status', async (projectId) => {
      await ctx.status.set({ projectId, state: 'working', text: 'Indexing', progress: 0.4, actions: [{ command: 'sample.echo', title: 'Echo' }] });
      await ctx.status.clear(projectId);
      await ctx.status.clear();
    }),
  );
  const seen = [];
  ctx.agents.onEvent((e) => {
    seen.push(e.type);
    if (e.type === 'ping') ctx.agents.postMessage(e.agentId, 'pong ' + seen.length);
  });
}
