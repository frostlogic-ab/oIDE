import { describe, expect, it } from 'vitest';
import { AGENT_TITLE_MAX, AgentSpec, AgentStatus, holdsRunningSlot, ATTACHMENT_LIMITS, isArtifactConversation, takesRunningSlot, MESSAGE_ARTIFACT_LIMIT, AgentSummary, answeredQuestionInput, artifactConversationCapMessage, MAX_LIVE_ARTIFACT_CONVERSATIONS, askedQuestions, cleanAgentTitle, GateProducedBy, gateProducedByLine, repairAgentSummary, shortCliVersion } from './agent.js';
import { Commands, Events } from './ipc.js';

const base = { id: 'a1', projectId: 'p1', title: 'T', status: 'running', mode: 'auto', model: 'opus', createdAt: 1, updatedAt: 2 };

describe('repairAgentSummary', () => {
  it('returns a valid summary unchanged', () => {
    const r = repairAgentSummary({ ...base, activity: ['Read x'] });
    expect(r).toEqual({ summary: AgentSummary.parse({ ...base, activity: ['Read x'] }), dropped: [], issues: [] });
  });

  it('drops invalid optional fields and bad list items, keeping the agent', () => {
    const r = repairAgentSummary({
      ...base,
      diff: { files: -2, additions: 1, deletions: 0 },
      contextWindow: 0,
      activity: ['a', null, 'b', 7],
      subagents: [{ id: 's1', agentId: 'a1', name: 'n', task: 't', status: 'running' }, { id: 's2' }],
      pendingPermission: { requestId: 'r' },
    });
    expect(r.summary).toBeDefined();
    expect(r.summary!.activity).toEqual(['a', 'b']);
    expect(r.summary!.subagents.map((s) => s.id)).toEqual(['s1']);
    expect(r.summary!.diff).toBeUndefined();
    expect(r.summary!.pendingPermission).toBeUndefined();
    expect(r.summary!.contextWindow).toBe(200_000);
    expect(r.dropped).toEqual(expect.arrayContaining(['diff', 'contextWindow', 'activity[1]', 'activity[3]', 'subagents[1]', 'pendingPermission']));
    expect(r.issues.length).toBeGreaterThan(0);
  });

  it('backgroundCommands: an older summary without them parses to []; a bad entry is dropped, the rest kept', () => {
    const old = repairAgentSummary({ ...base });
    expect(old.summary!.backgroundCommands).toEqual([]);
    expect(old.summary!.backgroundTasks).toBe(0);
    const good = { id: 'bqcm7mzjh', agentId: 'a1', toolUseId: 'toolu_1', command: 'node finish.js', status: 'failed', startedAt: 1, endedAt: 2, exitCode: 3, outputTail: 'step 1\n' };
    const r = repairAgentSummary({ ...base, backgroundCommands: [good, { ...good, id: 'b2', status: 'exploded' }] });
    expect(r.summary!.backgroundCommands).toEqual([good]);
    expect(r.dropped).toEqual(['backgroundCommands[1]']);
    expect(repairAgentSummary({ ...base, backgroundCommands: 'nope' }).summary!.backgroundCommands).toEqual([]);
  });

  it('backgroundCommands reach the renderer through agents.list and the agents.summary update', () => {
    const cmd = { id: 'bqho35tj9', agentId: 'a1', toolUseId: 'toolu_1', subagentId: 'toolu_agent', command: 'node later.js', status: 'running', startedAt: 1, timeoutMs: 3000 };
    const s = { ...base, backgroundCommands: [cmd] };
    expect(Commands['agents.list'].output.parse([s])[0]!.backgroundCommands).toEqual([cmd]);
    expect(Events['agents.summary'].parse(s).backgroundCommands).toEqual([cmd]);
    expect(Events['agents.summary'].parse(base).backgroundCommands).toEqual([]);
  });

  it('cannot invent required fields', () => {
    expect(repairAgentSummary({ ...base, status: 'exploded' }).summary).toBeUndefined();
    expect(repairAgentSummary({ ...base, id: undefined }).summary).toBeUndefined();
    expect(repairAgentSummary('nope').summary).toBeUndefined();
  });
});

describe('AgentSpec.extensionsOnly', () => {
  const input = { projectId: 'p1', title: 'Fix login', goal: 'Fix it', strategy: { kind: 'single', lead: { model: 'sonnet' } } };

  it('a spec without it parses as before, with no such key', () => {
    const spec = AgentSpec.parse({ ...input, extensions: ['e1'] });
    expect(spec.extensions).toEqual(['e1']);
    expect(spec).not.toHaveProperty('extensionsOnly');
    expect(AgentSpec.parse(input).extensions).toEqual([]);
  });

  it('is kept when the spec is written to JSON and parsed again; only `true` is a value', () => {
    const spec = AgentSpec.parse({ ...input, extensions: [], extensionsOnly: true });
    const saved = AgentSpec.parse(JSON.parse(JSON.stringify(spec)));
    expect(saved).toEqual(spec);
    expect(saved).toMatchObject({ extensions: [], extensionsOnly: true });
    expect(AgentSpec.safeParse({ ...input, extensionsOnly: false }).success).toBe(false);
  });
});

describe('archive contract', () => {
  it('accepts archive info and the new commands and event', () => {
    const s = AgentSummary.parse({ ...base, status: 'stopped', archived: { at: 5, reason: 'merged', mergeCommit: 'abc' }, interrupted: { at: 4, reason: 'crash' }, costUsd: 1.5 });
    expect(s.archived).toEqual({ at: 5, reason: 'merged', mergeCommit: 'abc', worktreeRemoved: false });
    expect(() => AgentSummary.parse({ ...base, archived: { at: 5, reason: 'lost' } })).toThrow();
    expect(Commands['agents.listArchived'].input.parse({})).toEqual({ limit: 50 });
    expect(() => Commands['agents.listArchived'].input.parse({ limit: 1000 })).toThrow();
    // The artifact Agent panel's History filters by artifact.
    expect(Commands['agents.listArchived'].input.parse({ artifactId: 'art-1' })).toEqual({ artifactId: 'art-1', limit: 50 });
    expect(() => Commands['agents.listArchived'].input.parse({ artifactId: '' })).toThrow();
    // Plan with an agent starts alongside the board's conversations: no Stop and plan (an old `stop` is dropped).
    expect(Commands['artifacts.planBoard'].input.parse({ id: 'b1', goal: 'Add SSO', stop: true })).toEqual({ id: 'b1', goal: 'Add SSO', context: [], source: 'header' });
    // At most three live conversations per artifact (ADR 0017, amendment 2026-12-07).
    expect(MAX_LIVE_ARTIFACT_CONVERSATIONS).toBe(3);
    expect(artifactConversationCapMessage('Sort the cards')).toBe(
      `This artifact already has 3 live conversations, the most at once. End one first ("Sort the cards", for example): the × on its tab at the top of the Agent panel. It stays in History.`,
    );
    expect(Commands['agents.deletePermanently'].output.parse({ deleted: true })).toEqual({ deleted: true });
    expect(Events['agents.archived'].parse(s).archived?.reason).toBe('merged');
  });
});

describe('cleanAgentTitle', () => {
  it('keeps one tidy line: no wrapping quotes, label, trailing full stop or control characters', () => {
    expect(cleanAgentTitle('  "Fix the  flaky\ninvoice test."  ')).toBe('Fix the flaky invoice test');
    expect(cleanAgentTitle('Title: **Add dark mode**')).toBe('Add dark mode');
    expect(cleanAgentTitle('“Ajouter le mode sombre”')).toBe('Ajouter le mode sombre');
    expect(cleanAgentTitle('Use v2.1 API')).toBe('Use v2.1 API');
    expect(cleanAgentTitle('Bad‮ltr\u0007')).toBe('Bad ltr');
    expect(cleanAgentTitle('Fix⁠ed﻿ lo­gin؜')).toBe('Fixed login');
    expect(cleanAgentTitle('⁠﻿')).toBeUndefined();
    expect(cleanAgentTitle('Hidden\u{e0041}\u{e0042} textㅤ')).toBe('Hidden text');
    expect(cleanAgentTitle('`foo` and `bar`')).toBe('`foo` and `bar`');
    expect(cleanAgentTitle('**Fix** the *bug*')).toBe('**Fix** the *bug*');
    expect(cleanAgentTitle('"Title: Foo"')).toBe('Foo');
    expect(cleanAgentTitle(`"it's fine'`)).toBe(`"it's fine'`);
  });

  it('returns undefined when nothing is left, and caps the length', () => {
    expect(cleanAgentTitle(' . \n ')).toBeUndefined();
    expect(cleanAgentTitle('')).toBeUndefined();
    const long = cleanAgentTitle('word '.repeat(40))!;
    expect([...long]).toHaveLength(AGENT_TITLE_MAX);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('AskUserQuestion', () => {
  const input = { questions: [{ question: 'Which one?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] };

  it('reads the questions of an AskUserQuestion request only', () => {
    expect(askedQuestions({ toolName: 'AskUserQuestion', input })?.[0]?.question).toBe('Which one?');
    expect(askedQuestions({ toolName: 'Bash', input })).toBeUndefined();
    expect(askedQuestions({ toolName: 'AskUserQuestion', input: { questions: [] } })).toBeUndefined();
    expect(askedQuestions({ toolName: 'AskUserQuestion', input: null })).toBeUndefined();
  });

  it('keeps the original questions and only answers to them', () => {
    expect(answeredQuestionInput(input, { answers: { 'Which one?': 'B', Other: 'x' } })).toEqual({ ...input, answers: { 'Which one?': 'B' } });
  });

  it('gives nothing when no question was answered', () => {
    expect(answeredQuestionInput(input, { answers: { 'Which one?': '   ' } })).toBeUndefined();
    expect(answeredQuestionInput(input, { answers: {} })).toBeUndefined();
    expect(answeredQuestionInput(input, undefined)).toBeUndefined();
    expect(answeredQuestionInput({ command: 'ls' }, { answers: { 'Which one?': 'A' } })).toBeUndefined();
  });
});

describe('gateProducedByLine and shortCliVersion', () => {
  const hash = 'a1b2c3'.padEnd(64, '0');
  it('names the oIDE version, the checks list with its acceptance and source, and the reviewer', () => {
    expect(gateProducedByLine({ oide: '0.42.1', checksList: { hash, source: 'checkout', accepted: true }, reviewer: { cli: 'codex', version: '1.3' } })).toBe('oIDE 0.42.1 · checks list a1b2c3 (accepted) · reviewer Codex 1.3');
    expect(gateProducedByLine({ oide: '0.42.1', checksList: { hash, source: 'default-branch', accepted: false }, reviewer: { cli: 'claude' } })).toBe('oIDE 0.42.1 · checks list a1b2c3 (not accepted, from the default branch) · reviewer Claude Code');
    expect(gateProducedByLine({ oide: 'unknown' })).toBe('oIDE unknown · no checks list read · no reviewer');
  });
  it('a kept review names the earlier reviewer, or says it was not recorded', () => {
    const list = { hash, source: 'checkout' as const, accepted: true };
    expect(gateProducedByLine({ oide: '0.42.1', checksList: list, reviewer: { cli: 'codex', version: '1.3', kept: true } })).toBe('oIDE 0.42.1 · checks list a1b2c3 (accepted) · reviewer Codex 1.3 (earlier pass kept)');
    expect(gateProducedByLine({ oide: '0.42.1', checksList: list, reviewer: { kept: true } })).toBe('oIDE 0.42.1 · checks list a1b2c3 (accepted) · reviewer not recorded (earlier pass kept)');
  });
  it('keeps only a version out of what a CLI prints', () => {
    expect(shortCliVersion('2.1.3 (Claude Code)')).toBe('2.1.3');
    expect(shortCliVersion('codex-cli 0.46.0')).toBe('0.46.0');
    expect(shortCliVersion('1.3')).toBe('1.3');
    expect(shortCliVersion('no version here')).toBeUndefined();
    expect(shortCliVersion(undefined)).toBeUndefined();
  });
  it('the schema refuses a hash that is not one', () => {
    expect(GateProducedBy.safeParse({ oide: '0.42.1', checksList: { hash: '../etc', source: 'checkout', accepted: true } }).success).toBe(false);
  });
});

describe('artifacts.planBoard attachments', () => {
  const image = { kind: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgoAAAAN', name: 'layout.png' };
  const plan = (attachments: unknown) => Commands['artifacts.planBoard'].input.safeParse({ id: 'board-1', goal: 'Fix the layout', attachments });

  it('accepts screenshots with the goal, as artifacts.startAgent does', () => {
    const r = plan([image, { ...image, name: 'error.png' }]);
    expect(r.success).toBe(true);
    expect(r.data?.attachments).toHaveLength(2);
    expect(Commands['artifacts.planBoard'].input.safeParse({ id: 'board-1', goal: 'x' }).success).toBe(true);
  });

  it('refuses more than the MessageAttachments limit and a malformed image', () => {
    expect(plan(Array.from({ length: ATTACHMENT_LIMITS.count }, () => image)).success).toBe(true);
    expect(plan(Array.from({ length: ATTACHMENT_LIMITS.count + 1 }, () => image)).success).toBe(false);
    expect(plan([{ ...image, dataBase64: 'not base64!' }]).success).toBe(false);
  });
});

describe('artifacts.startAgent context', () => {
  const start = (context: unknown) => Commands['artifacts.startAgent'].input.safeParse({ id: 'design-1', text: 'Build it', context });
  const art = (i: number) => ({ kind: 'artifact', id: `art-${i}`, title: `Artifact ${i}` });

  it(`accepts up to ${MESSAGE_ARTIFACT_LIMIT} artifact chips and refuses more`, () => {
    expect(Commands['artifacts.startAgent'].input.safeParse({ id: 'design-1', text: 'Build it' }).success).toBe(true);
    const ok = start(Array.from({ length: MESSAGE_ARTIFACT_LIMIT }, (_, i) => art(i)));
    expect(ok.success).toBe(true);
    expect(ok.data?.context).toHaveLength(MESSAGE_ARTIFACT_LIMIT);
    expect(start(Array.from({ length: MESSAGE_ARTIFACT_LIMIT + 1 }, (_, i) => art(i))).success).toBe(false);
  });

  it('refuses URL and file chips with a clear message', () => {
    const url = start([art(1), { kind: 'url', url: 'https://example.com', title: 'Example' }]);
    expect(url.success).toBe(false);
    expect(url.error?.issues[0]?.message).toMatch(/Attach artifacts only/);
    expect(start([{ kind: 'file', path: 'src/app.ts' }]).success).toBe(false);
  });
});

describe('video export agents (ADR 0052)', () => {
  it('takesRunningSlot: a video export agent counts toward Max running; other artifact agents still do not', () => {
    expect(takesRunningSlot({ workIn: 'artifact-folder', purpose: 'video-export' })).toBe(true);
    expect(takesRunningSlot({ workIn: 'artifact-folder' })).toBe(false);
    expect(takesRunningSlot({ workIn: 'worktree-from-main' })).toBe(true);
    expect(takesRunningSlot(undefined)).toBe(true);
    const spec = AgentSpec.parse({ projectId: 'p1', title: 'Video', goal: 'Make it', workIn: 'artifact-folder', artifactId: 'art-1', purpose: 'video-export', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    expect(takesRunningSlot(spec)).toBe(true);
    expect(takesRunningSlot({ ...spec, purpose: undefined })).toBe(false);
  });

  it('holdsRunningSlot: starting, running and needs-permission hold a slot, unless the agent takes none', () => {
    const holding = AgentStatus.options.filter((status) => holdsRunningSlot({ status }));
    expect(new Set(holding)).toEqual(new Set(['starting', 'running', 'needs-permission']));
    expect(holdsRunningSlot({ status: 'running', workIn: 'artifact-folder' })).toBe(false);
    expect(holdsRunningSlot({ status: 'running', workIn: 'artifact-folder', purpose: 'video-export' })).toBe(true);
    expect(holdsRunningSlot({ status: 'running', kind: 'orchestrator' })).toBe(false);
  });

  it('is not one of its design’s conversations; purpose and videoExport are on the summary', () => {
    expect(isArtifactConversation({ artifactId: 'art-1' })).toBe(true);
    expect(isArtifactConversation({ artifactId: 'art-1', purpose: 'video-export' })).toBe(false);
    expect(isArtifactConversation({})).toBe(false);
    const s = AgentSummary.parse({
      ...base,
      workIn: 'artifact-folder',
      artifactId: 'art-1',
      purpose: 'video-export',
      videoExport: { artifactId: 'art-1', artifactTitle: 'Login', options: { goal: 'Show sign-in' }, takes: [{ n: 1, path: '/v/take-1', at: 3 }] },
    });
    expect(s).toMatchObject({ purpose: 'video-export', videoExport: { options: { durationSec: 30, aspect: '16:9', voice: null }, takes: [{ n: 1 }] } });
    expect(AgentSpec.shape.purpose.safeParse('design').success).toBe(false);
  });

  it('artifacts.startAgent refuses a purpose (only Export video… starts a video export agent)', () => {
    const input = Commands['artifacts.startAgent'].input;
    expect(input.safeParse({ id: 'art-1', text: 'Make a video' }).success).toBe(true);
    const r = input.safeParse({ id: 'art-1', text: 'Make a video', purpose: 'video-export' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]).toMatchObject({ path: ['purpose'], message: expect.stringMatching(/Export video/) });
  });
});

describe('research agents (ADR 0056)', () => {
  it('take no Max running slot and are one of their record’s conversations', () => {
    expect(takesRunningSlot({ workIn: 'artifact-folder', purpose: 'research' })).toBe(false);
    expect(isArtifactConversation({ artifactId: 'art-1', purpose: 'research' })).toBe(true);
    const spec = AgentSpec.parse({ projectId: 'p1', title: 'Research: SSO', goal: 'Study it', workIn: 'artifact-folder', artifactId: 'art-1', purpose: 'research', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    expect(takesRunningSlot(spec)).toBe(false);
    expect(AgentSummary.parse({ ...base, workIn: 'artifact-folder', artifactId: 'art-1', purpose: 'research' }).purpose).toBe('research');
  });

  it('artifacts.startAgent refuses the research purpose (only artifacts.startResearch starts one)', () => {
    expect(Commands['artifacts.startAgent'].input.safeParse({ id: 'art-1', text: 'Research it', purpose: 'research' }).success).toBe(false);
  });
});
