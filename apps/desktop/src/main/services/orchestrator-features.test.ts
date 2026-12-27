import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OideMcpServer, type AgentsBackend, type AgentToolHandlers, type ArtifactsBackend } from '@oide/mcp-server';
import { Commands, featureMapProblems, LANDING_MODES, landingModeOf, ORCHESTRATOR_LEFT_OUT, ORCHESTRATOR_LEFT_OUT_WHEN, parseFeatureFile, READINESS_STATION_IDS, Settings, TELEMETRY_SCREENS, type FeatureMapRegistry } from '@oide/protocol';
import { defaultSettings } from '@oide/store';
import { bundledGuideSources } from './orchestrator-guide.js';

/**
 * The feature map is kept current (wiki orchestrator.md › The feature map and project status): every command, tool,
 * readiness station, screen and guide page a feature file names exists, and every top-level `Commands` area has a file.
 * The screen registry's own check is `renderer/src/screens/registry.features.test.ts`.
 */

const sources = bundledGuideSources();
const dirs: string[] = [];
let server: OideMcpServer;
let orchestratorTools: Set<string>;

/** The tools a real MCP server offers the orchestrator, with every backend main gives it (stubs: only listing runs). */
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oide-features-'));
  dirs.push(dir);
  const orch = (id: string) => id === 'agt-orch';
  const never = () => Promise.reject(new Error('not in this test'));
  server = new OideMcpServer({
    appDataDir: dir,
    artifacts: { readBoard: never, updateBoard: never } as unknown as ArtifactsBackend,
    agents: { canStart: () => true } as unknown as AgentsBackend,
    orchestrator: { isOrchestrator: orch, uiOpen: () => ({ ok: true }), listPrompts: () => [], answerPrompt: never, approveCards: never, say: never },
    orchestratorAgents: { isOrchestrator: orch, startArtifactAgent: never, send: never, read: never, follow: never },
    orchestratorCommands: { isOrchestrator: orch, list: () => ({ areas: [], note: '' }), invoke: never },
    orchestratorGuide: { isOrchestrator: orch, guide: () => ({}), projectStatus: never },
    orchestratorPlans: { isOrchestrator: orch, update: never, listForOrchestrator: never },
    orchestratorThread: { isOrchestrator: orch, search: never, read: never },
    orchestratorWishes: { isOrchestrator: orch, keep: never },
    orchestratorTopics: { isOrchestrator: orch, set: never },
  });
  await server.start();
  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const reg = await server.registerAgent('agt-orch', handlers, {}, {});
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
  orchestratorTools = new Set((await client.listTools()).tools.map((t) => t.name));
  await client.close();
});
afterAll(async () => {
  await server?.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const registry = (): FeatureMapRegistry => ({
  commands: new Set(Object.keys(Commands)),
  tools: orchestratorTools,
  stations: new Set(READINESS_STATION_IDS),
  screens: TELEMETRY_SCREENS,
  guide: sources.guide,
});

describe('the feature map is current', () => {
  it('has a feature file for every capability the card names, and the examples', () => {
    const ids = Object.keys(sources.features).map((f) => f.replace(/\.md$/, ''));
    for (const id of ['doc', 'design', 'design-comments', 'whiteboard', 'board', 'artifact-agents', 'video-export', 'artifact-folders-and-import', 'plan-with-an-agent', 'plan-the-build', 'single-agent', 'subagents-and-models', 'codex-and-antigravity', 'spawn', 'focus', 'wall', 'worktrees', 'verification-gate', 'landing-and-merge', 'review', 'source-control', 'autopilot', 'autopilot-line', 'schedules', 'human-paths-and-permissions', 'projects', 'extensions-and-marketplace', 'usage-and-flow', 'settings']) {
      expect(ids, id).toContain(id);
    }
    expect(sources.examples).toMatch(/^# Worked examples \(examples, not scripts\)/);
    // The Autopilot screen's own file (the line, its past runs and settings); `autopilot` keeps the switch and readiness.
    expect(Object.entries(sources.features).filter(([, t]) => parseFeatureFile(t).meta.screens.includes('autopilot')).map(([n]) => n)).toEqual(['autopilot-line.md']);
    expect(Object.keys(sources.guide)).toContain('worktrees-and-review.md');
  });

  it('the orchestrator has the tools the files may name', () => {
    for (const t of ['oide_guide', 'project_status', 'oide_commands', 'oide_invoke', 'ui_open', 'artifact_agent_start', 'agent_send', 'agent_read', 'work_follow', 'board_read', 'board_update', 'cards_approve', 'agents_start']) expect(orchestratorTools, t).toContain(t);
  });

  it("the orchestrator's own file names work_follow", () => {
    const { meta, body } = parseFeatureFile(sources.features['orchestrator.md']!);
    expect(meta.tools).toContain('work_follow');
    expect(body).toContain('`work_follow`');
  });

  it('approves cards with cards_approve, never with artifacts.boardApprove (it needs a hash the orchestrator does not have)', () => {
    for (const name of ['board.md', 'autopilot.md', 'orchestrator.md']) {
      const { meta, body } = parseFeatureFile(sources.features[name]!);
      expect(meta.tools, name).toContain('cards_approve');
      expect(body, name).toContain('`cards_approve`');
    }
    expect(sources.examples).toContain('`cards_approve`');
    for (const [name, text] of [...Object.entries(sources.features), ['examples.md', sources.examples] as const]) expect(text, name).not.toContain('artifacts.boardApprove');
  });

  it('says how to change how work lands: the key and every value as the settings schema has them', () => {
    const { meta, body } = parseFeatureFile(sources.features['landing-and-merge.md']!);
    expect(meta.commands).toContain('settings.update');
    const key = /The key is `([\w.]+)\.<projectId>`/.exec(body)?.[1];
    expect(key).toBe('agents.landing.mode');
    // The values listed under it, in the schema's own order: a new or renamed LandingMode fails here.
    expect([...body.matchAll(/^ {2}- `(\w+)`: /gm)].map((m) => m[1])).toEqual([...LANDING_MODES]);
    // The schema drops an unknown key, so a renamed one would read back as Manual.
    for (const mode of LANDING_MODES) {
      const settings = defaultSettings() as unknown as Record<string, unknown>;
      const path = key!.split('.');
      const parent = path.slice(0, -1).reduce((at, k) => at[k] as Record<string, unknown>, settings);
      parent[path.at(-1)!] = { p1: mode };
      expect(landingModeOf(Settings.parse(settings), 'p1'), mode).toBe(mode);
    }
    expect(body).toMatch(/`pull_request`: needs a trusted project/);
    expect(body).toMatch(/`merge_main`: needs a trusted project with declared checks.*accepted those checks/);
  });

  it('every Settings section a refused command names is one the Settings screen has', () => {
    const screen = readFileSync(fileURLToPath(new URL('../../renderer/src/screens/Settings/index.tsx', import.meta.url)), 'utf8');
    const labels = [...screen.matchAll(/^ {2}\{ id: '\w+', label: '([^']+)', group: /gm)].map((m) => m[1]!);
    expect(labels).toEqual(expect.arrayContaining(['Claude Code', 'Antigravity', 'Codex', 'Projects']));
    const reasons = [...Object.values(ORCHESTRATOR_LEFT_OUT), ...Object.values(ORCHESTRATOR_LEFT_OUT_WHEN).map((r) => r.reason)];
    const named = reasons.flatMap((r) => r.split('Settings › ').slice(1));
    expect(named.length).toBeGreaterThan(5);
    for (const text of named) expect(labels.some((l) => text.startsWith(l)), `Settings › ${text}`).toBe(true);
  });

  it('names only commands, tools, stations, screens and guide pages that exist, and covers every Commands area', () => {
    expect(featureMapProblems(sources.features, registry())).toEqual([]);
  });

  it('fails when a command a file names is renamed', () => {
    const reg = registry();
    const commands = new Set(reg.commands);
    commands.delete('artifacts.planBoard');
    commands.add('artifacts.planTheBoard');
    expect(featureMapProblems(sources.features, { ...reg, commands })).toEqual(expect.arrayContaining([expect.stringMatching(/names the command artifacts\.planBoard, which is not in Commands/)]));
  });

  it('fails when a new Commands area, tool, station or guide page is missing, and on a file without its sections', () => {
    const reg = registry();
    const commands = new Set([...reg.commands, 'telescope.point']);
    expect(featureMapProblems(sources.features, { ...reg, commands })).toEqual(['The Commands area "telescope" has no feature file (list it in a file\'s areas)']);
    const tools = new Set([...reg.tools].filter((t) => t !== 'project_status'));
    expect(featureMapProblems(sources.features, { ...reg, tools }).some((p) => p.includes('names the tool project_status, which the orchestrator lacks'))).toBe(true);
    const stations = new Set([...reg.stations].filter((s) => s !== 'checks'));
    expect(featureMapProblems(sources.features, { ...reg, stations }).some((p) => p.includes('names the readiness station checks'))).toBe(true);
    const { ['worktrees-and-review.md']: _gone, ...guide } = reg.guide;
    expect(featureMapProblems(sources.features, { ...reg, guide }).some((p) => p.includes('guide page worktrees-and-review.md'))).toBe(true);
    const broken = { ...sources.features, 'design.md': sources.features['design.md']!.replace('## Cost', '## Price') };
    expect(featureMapProblems(broken, reg)).toEqual(['design.md: no "## Cost" section']);
  });

  it('fails when a new screen has no feature file', () => {
    expect(featureMapProblems(sources.features, { ...registry(), screens: [...TELEMETRY_SCREENS, 'observatory'] })).toEqual(['The screen "observatory" has no feature file (list it in a file\'s screens)']);
  });

  it('every file answers the same questions in a few hundred words', () => {
    for (const [name, text] of Object.entries(sources.features)) {
      const words = parseFeatureFile(text).body.split(/\s+/).length;
      expect(words, name).toBeGreaterThan(120);
      expect(words, name).toBeLessThan(900);
    }
  });
});
