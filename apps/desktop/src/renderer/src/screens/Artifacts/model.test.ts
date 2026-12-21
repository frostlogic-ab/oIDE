import { describe, expect, it } from 'vitest';
import {
  ArtifactMeta,
  ArtifactUse,
  MAX_LIVE_ARTIFACT_CONVERSATIONS,
  type AgentSummary,
  type DesignCheckFinding,
} from '@oide/protocol';
import {
  activeRetrieval,
  adjacentVersion,
  restorableSide,
  goneCompareSides,
  isNotKeptMessage,
  notKeptMessage,
  olderVersionsGone,
  versionsKeptFor,
  stepCompareSides,
  designFromWhiteboardTitle,
  hasReference,
  referenceBrief,
  derivedDesignTitle,
  referencePaths,
  referencesNote,
  referenceFrom,
  whiteboardBrief,
  applyVariableEdits,
  colourKey,
  compareWithRules,
  makeVariableMode,
  makeVariablePlan,
  rulesColours,
  scanDesignStyles,
  textStyleFor,
  textStyleLabel,
  validVariableValue,
  variableName,
  variablesForColour,
  type StyleFile,
  agentsUsing,
  adjacentConversation,
  artifactAgentOf,
  conversationTabs,
  conversationToEnd,
  NEW_CONVERSATION,
  artifactConversations,
  conversationCompare,
  conversationVersionsLabel,
  buildFeedbackMessage,
  findingCounts,
  findingDetail,
  findingPin,
  frameFit,
  promotePlan,
  rebaseRefs,
  variantBlurb,
  variantsOf,
  variationsPrompt,
  isAgentWorking,
  nextPinNumber,
  pinWhere,
  previewSizeWidth,
  parsePreviewDims,
  parsePreviewSizing,
  formatPreviewDims,
  sizingForWidth,
  snippet,
  type FeedbackPin,
  authorLabel,
  baseName,
  canOpenClaudeLink,
  canOpenFigmaLink,
  canUpdateFromLink,
  contentForDiff,
  entryCandidates,
  fileTree,
  filterArtifacts,
  imageDataUrl,
  isArtifactSort,
  kindCounts,
  kindLabelOf,
  kindTabOf,
  isResearch,
  researchQuestionShown,
  sortArtifacts,
  openLinkOf,
  importLinkError,
  isClaudeLink,
  isImagePath,
  isPagePath,
  kindFromFiles,
  languageForPath,
  liveDecision,
  retrievalLine,
  sourceLanguage,
  stripFrontMatter,
  usageLine,
  validateContent,
  validateTitle,
  versionLabel,
  versionShortLabel,
} from './model';

const now = 1_800_000_000_000;
const meta = (id: string, kind: ArtifactMeta['kind'], projectId?: string, extra: Partial<ArtifactMeta> = {}) =>
  ArtifactMeta.parse({ id, slug: id, title: `T ${id}`, kind, projectId, location: 'app-data', version: 1, entry: 'x', createdAt: now, updatedAt: now, ...extra });
const use = (agentId: string, op: ArtifactUse['op'], minsAgo: number) => ArtifactUse.parse({ artifactId: 'a', agentId, op, ts: now - minsAgo * 60_000 });
const agent = (id: string, status: AgentSummary['status']) =>
  ({ id, status, title: `Agent ${id}` }) as unknown as AgentSummary;

describe('artifacts model', () => {
  it('filters by kind, project and query', () => {
    const list = [meta('one', 'design', 'p1'), meta('two', 'doc', 'p2'), meta('three', 'doc', 'p1')];
    expect(filterArtifacts(list, { kind: 'doc', project: 'all', query: '' }).map((a) => a.id)).toEqual(['two', 'three']);
    expect(filterArtifacts(list, { kind: 'all', project: 'p1', query: '' }).map((a) => a.id)).toEqual(['one', 'three']);
    expect(filterArtifacts(list, { kind: 'all', project: 'all', query: 'T TWO' }).map((a) => a.id)).toEqual(['two']);
    expect(filterArtifacts(list, { kind: 'all', project: 'all', query: 'p2' }, (id) => id ?? '').map((a) => a.id)).toEqual(['two']);
  });

  describe('sortArtifacts', () => {
    const at = (id: string, kind: ArtifactMeta['kind'], title: string, updatedAt: number, createdAt: number) => meta(id, kind, undefined, { title, updatedAt, createdAt });
    // `b2` and `b1` tie on every key but their id; `c` and `a` tie on the name without case.
    const list = [
      at('c', 'board', 'Alpha', now - 3, now - 1),
      at('b2', 'doc', 'Sprint 10', now - 1, now - 2),
      at('a', 'design', 'alpha', now - 2, now - 3),
      at('b1', 'doc', 'Sprint 10', now - 1, now - 2),
      at('d', 'whiteboard', 'Sprint 2', now, now - 4),
    ];
    const ids = (sort: Parameters<typeof sortArtifacts>[1]) => sortArtifacts(list, sort).map((a) => a.id);

    it('Last edited: newest first, ties by id', () => expect(ids('edited')).toEqual(['d', 'b1', 'b2', 'a', 'c']));
    it('Name: A to Z without case, numbers in order, ties by id', () => expect(ids('name')).toEqual(['a', 'c', 'd', 'b1', 'b2']));
    it("Kind: the tabs' order, then by name, ties by id", () => expect(ids('kind')).toEqual(['a', 'b1', 'b2', 'd', 'c']));
    it('Created: newest first, ties by id', () => expect(ids('created')).toEqual(['c', 'b1', 'b2', 'a', 'd']));
    it('leaves the list it was given as it was, and gives the same order whatever order it came in', () => {
      const before = list.map((a) => a.id);
      expect(sortArtifacts([...list].reverse(), 'edited').map((a) => a.id)).toEqual(ids('edited'));
      expect(list.map((a) => a.id)).toEqual(before);
    });
    it('knows its orders', () => {
      expect(['edited', 'name', 'kind', 'created'].every(isArtifactSort)).toBe(true);
      expect(isArtifactSort('size')).toBe(false);
      expect(isArtifactSort(null)).toBe(false);
    });
  });

  it('counts each kind tab', () => {
    expect(kindCounts([meta('one', 'design'), meta('two', 'doc'), meta('three', 'doc')])).toEqual({ all: 3, design: 1, doc: 2, research: 0, whiteboard: 0, board: 0 });
  });

  describe('research records (ADR 0056)', () => {
    const record = (id: string, projectId?: string) => meta(id, 'doc', projectId, { title: `Research: ${id}`, research: { question: `Should we ${id}?` } });
    const list = [meta('plain', 'doc', 'p1'), record('sso', 'p1'), meta('ui', 'design', 'p1'), record('cache', 'p2')];
    const ids = (f: Partial<Parameters<typeof filterArtifacts>[1]>) => filterArtifacts(list, { kind: 'all', project: 'all', query: '', ...f }).map((a) => a.id);

    it('isResearch: a doc marked research, nothing else', () => {
      expect(isResearch(record('sso'))).toBe(true);
      expect(isResearch(meta('plain', 'doc'))).toBe(false);
      expect(isResearch({ kind: 'design', research: { question: 'Why?' } })).toBe(false);
    });

    it('Research lists only records, Docs leaves them out, All shows both', () => {
      expect(ids({ kind: 'research' })).toEqual(['sso', 'cache']);
      expect(ids({ kind: 'doc' })).toEqual(['plain']);
      expect(ids({ kind: 'all' })).toEqual(['plain', 'sso', 'ui', 'cache']);
    });

    it('search and scope work as before, and "research" finds the records', () => {
      expect(ids({ kind: 'research', project: 'p1' })).toEqual(['sso']);
      expect(ids({ kind: 'research', query: 'cache' })).toEqual(['cache']);
      expect(ids({ query: 'research' })).toEqual(['sso', 'cache']);
      expect(ids({ query: 'doc' })).toEqual(['plain', 'sso', 'cache']);
    });

    it('counts records under Research, not Docs', () => {
      expect(kindCounts(list)).toEqual({ all: 4, design: 1, doc: 1, research: 2, whiteboard: 0, board: 0 });
      expect(kindTabOf(record('sso'))).toBe('research');
      expect(kindLabelOf(record('sso'))).toBe('Research record');
      expect(kindLabelOf(meta('plain', 'doc'))).toBe('Doc');
    });

    it('cuts the question at 300 characters', () => {
      expect(researchQuestionShown('  Should we add SSO?  ')).toBe('Should we add SSO?');
      const long = researchQuestionShown('x'.repeat(400));
      expect(long).toHaveLength(300);
      expect(long.endsWith('…')).toBe(true);
      expect(researchQuestionShown('y'.repeat(300))).toBe('y'.repeat(300));
    });
  });

  it('summarises agent use like the design', () => {
    expect(usageLine([], {}, now)).toEqual({ text: 'Not used by agents', live: false });
    expect(usageLine([use('x', 'read', 5), use('y', 'read', 3), use('x', 'read', 1)], {}, now).text).toBe('Read by 2 agents');
    expect(usageLine([use('x', 'write', 2)], { x: agent('x', 'running') }, now)).toEqual({ text: 'Being written by an agent', live: true });
    expect(usageLine([use('x', 'write', 60)], { x: agent('x', 'running') }, now).text).toBe('Written by an agent · 1h ago');
    expect(usageLine([use('x', 'write', 2)], { x: agent('x', 'done') }, now).live).toBe(false);
  });

  it('groups agents using an artifact into reads / writes', () => {
    expect(agentsUsing([use('x', 'read', 9), use('x', 'write', 5), use('y', 'read', 1), use('z', 'list', 1)])).toEqual([
      { agentId: 'y', op: 'reads', ts: now - 60_000 },
      { agentId: 'x', op: 'writes', ts: now - 5 * 60_000 },
    ]);
  });

  it('labels versions', () => {
    const t = (id: string) => (id === 'a1' ? 'Window shell layout' : undefined);
    expect(versionLabel({ version: 4, ts: now, author: 'user', note: 'Edited by you' }, t, now)).toMatch(/^v4 · edited by you · \d\d:\d\d$/);
    expect(versionLabel({ version: 3, ts: now, author: 'agent:a1', note: 'Added a focus view' }, t, now)).toMatch(/^v3 · Window shell layout agent · added a focus view · /);
    // A card that followed its agent: oIDE moved it.
    expect(versionLabel({ version: 5, ts: now, author: 'oide', note: 'Moved "Fix login" to In review' }, t, now)).toMatch(/^v5 · oIDE · moved "Fix login" to In review · /);
  });

  it('labels versions short (who wrote it, no note or time) for Compare › Visual', () => {
    const t = (id: string) => (id === 'a1' ? 'Window shell layout' : undefined);
    expect(versionShortLabel({ version: 3, author: 'user' }, t)).toBe('v3 · edited by you');
    expect(versionShortLabel({ version: 5, author: 'agent:a1' }, t)).toBe('v5 · Window shell layout agent');
    expect(versionShortLabel({ version: 6, author: 'agent:gone' }, t)).toBe('v6 · gone agent');
  });

  it('only treats https claude.ai links as claude.ai', () => {
    expect(isClaudeLink('https://claude.ai/public/artifacts/1')).toBe(true);
    expect(isClaudeLink('https://x.claude.site/a')).toBe(true);
    expect(isClaudeLink('http://claude.ai/a')).toBe(false);
    expect(isClaudeLink('https://claude.ai.evil.example/a')).toBe(false);
    expect(isClaudeLink(undefined)).toBe(false);
  });

  it('opens only claude.ai links, whatever shape they have', () => {
    expect(canOpenClaudeLink('https://claude.ai/public/artifacts/0b6c-main-window-v2')).toBe(true);
    expect(canOpenClaudeLink('https://claude.site/artifacts/x')).toBe(false);
  });

  it('explains why a link cannot be imported', () => {
    expect(importLinkError('https://claude.ai/artifact/MyEmjmATV3mpUv6SZmFj4T')).toBeUndefined();
    expect(importLinkError('https://claude.ai/chat/0b6c3f2a-1111-4222-8333-444455556666')).toMatch(/chat link/);
    expect(importLinkError('https://example.com/a')).toBe('Only https links on claude.ai or figma.com can be imported.');
    expect(importLinkError('nope')).toBe('Not a valid link.');
    // Figma (ADR 0047): a frame link passes, a whole file says how to copy a frame's link.
    expect(importLinkError('https://www.figma.com/design/AbCdEf0123456789xyz/Site?node-id=1-2')).toBeUndefined();
    expect(importLinkError('https://www.figma.com/file/AbCdEf0123456789xyz/Site')).toBe('Copy a link to a frame: right-click it › Copy link.');
  });

  it('opens claude.ai links in claude.ai and Figma frames in Figma (www.figma.com only)', () => {
    expect(openLinkOf('https://claude.ai/design/p/x')).toEqual({ url: 'https://claude.ai/design/p/x', label: 'claude.ai' });
    const frame = 'https://www.figma.com/design/AbCdEf0123456789xyz/Site?node-id=1-2';
    expect(openLinkOf(frame)).toEqual({ url: frame, label: 'Figma' });
    expect(canOpenFigmaLink(frame)).toBe(true);
    expect(canOpenFigmaLink('https://figma.com/design/AbCdEf0123456789xyz/Site?node-id=1-2')).toBe(false);
    expect(canOpenFigmaLink('https://www.figma.com.evil.io/design/AbCdEf0123456789xyz/Site?node-id=1-2')).toBe(false);
    expect(openLinkOf('https://claude.site/artifacts/x')).toBeUndefined();
    expect(openLinkOf(undefined)).toBeUndefined();
  });

  it('detects the kind a set of files makes, like main', () => {
    for (const f of ['a.jsx', 'a.tsx', 'a.svg', 'a.html', 'site.css']) expect(kindFromFiles([f])).toBe('design');
    expect(kindFromFiles(['README.md', 'shots/a.png'])).toBe('doc');
    expect(kindFromFiles(['a.png', 'b.jpg'])).toBe('design');
    expect(kindFromFiles(['board.excalidraw', 'notes.md'])).toBe('whiteboard');
    expect(kindFromFiles(['notes.md'])).toBe('doc');
    expect(kindFromFiles([])).toBe('doc');
  });

  it('lists the pages a design can open on, index first', () => {
    expect(entryCandidates(['site.css', 'pricing.html', 'about.htm', 'index.html', 'pricing.html'])).toEqual(['index.html', 'about.htm', 'pricing.html']);
    expect(entryCandidates(['site.css'])).toEqual([]);
    expect(baseName('C:\\Downloads\\site\\index.html')).toBe('index.html');
    expect(baseName('/Users/you/site/')).toBe('site');
  });

  it('says what a retrieval is doing, for the card and the detail pane', () => {
    const retrieval = (status: 'retrieving' | 'ready' | 'failed') => ({ status, trigger: 'import' as const, startedAt: now });
    expect(activeRetrieval(meta('a', 'design'))).toBeNull();
    expect(activeRetrieval(meta('a', 'design', 'p', { retrieval: retrieval('ready') }))).toBeNull();
    expect(retrievalLine(meta('a', 'design', 'p', { version: 0, retrieval: retrieval('retrieving') }))).toEqual({ text: 'Retrieving with an agent', tone: 'live' });
    expect(retrievalLine(meta('a', 'design', 'p', { version: 0, retrieval: retrieval('failed') }))).toEqual({ text: 'Retrieval failed', tone: 'bad' });
    expect(retrievalLine(meta('a', 'design', 'p', { version: 3, retrieval: retrieval('failed') }))).toEqual({ text: 'Update failed', tone: 'bad' });
    expect(retrievalLine(meta('a', 'design', 'p', { retrieval: retrieval('ready') }))).toBeNull();
    expect(canUpdateFromLink(meta('a', 'design', 'p', { importedFrom: 'https://claude.ai/design/p/x' }))).toBe(true);
    expect(canUpdateFromLink(meta('a', 'design', 'p', { importedFrom: 'https://claude.site/artifacts/x' }))).toBe(false);
    expect(canUpdateFromLink(meta('a', 'design', 'p', { importedFrom: 'https://www.figma.com/design/AbCdEf0123456789xyz/Site?node-id=1-2' }))).toBe(true);
    expect(canUpdateFromLink(meta('a', 'design'))).toBe(false);
  });

  it('strips front matter and validates whiteboards', () => {
    expect(stripFrontMatter('---\ntitle: x\n---\n# Hi')).toBe('# Hi');
    expect(validateContent('whiteboard', '{"elements":[]}')).toBeNull();
    expect(validateContent('whiteboard', '[1]')).toMatch(/JSON object/);
    expect(validateContent('whiteboard', '{')).toMatch(/Not valid JSON/);
    expect(validateContent('doc', '{')).toBeNull();
  });
});

describe('artifact editors model', () => {
  it('decides what an open editor does with a newer version', () => {
    const own = new Set([3]);
    expect(liveDecision({ baseVersion: 2, incomingVersion: 2, ownVersions: own, dirty: true })).toBe('none');
    expect(liveDecision({ baseVersion: 4, incomingVersion: 3, ownVersions: own, dirty: false })).toBe('none');
    expect(liveDecision({ baseVersion: 2, incomingVersion: 3, ownVersions: own, dirty: true })).toBe('own');
    expect(liveDecision({ baseVersion: 2, incomingVersion: 4, ownVersions: own, dirty: false })).toBe('reload');
    expect(liveDecision({ baseVersion: 2, incomingVersion: 4, ownVersions: own, dirty: true })).toBe('conflict');
  });

  it('names authors, languages and diff text', () => {
    const title = (id: string) => (id === 'a1' ? 'Retry policy' : undefined);
    expect(authorLabel('user', title)).toBe('you');
    expect(authorLabel(undefined, title)).toBe('you');
    expect(authorLabel('agent:a1', title)).toBe('Retry policy agent');
    expect(authorLabel('oide', title)).toBe('oIDE');
    expect(authorLabel('agent:zz', title)).toBe('zz agent');
    expect(sourceLanguage('doc')).toBe('markdown');
    expect(sourceLanguage('design')).toBe('html');
    expect(sourceLanguage('design', 'index.html')).toBe('html');
    expect(sourceLanguage('design', 'App.jsx')).toBe('javascript');
    expect(sourceLanguage('design', 'project/Main.html')).toBe('html');
    expect(sourceLanguage('design', 'shots/a.png')).toBe('html');
    expect(sourceLanguage('whiteboard')).toBe('json');
    expect(languageForPath('site.css')).toBe('css');
    expect(languageForPath('canvas.json')).toBe('json');
    expect(languageForPath('src/App.TSX')).toBe('typescript');
    expect(languageForPath('notes.md')).toBe('markdown');
    expect(languageForPath('LICENSE')).toBe('plaintext');
    expect(contentForDiff('whiteboard', '{"a":1,"b":[2]}')).toBe('{\n  "a": 1,\n  "b": [\n    2\n  ]\n}\n');
    expect(contentForDiff('whiteboard', 'not json')).toBe('not json');
    expect(contentForDiff('doc', '{"a":1}')).toBe('{"a":1}');
  });

  it('builds a compact file tree: folders first, sorted, with depth', () => {
    const f = (path: string, text = true) => ({ path, size: 10, text });
    const rows = fileTree([f('site.css'), f('shots/b.png', false), f('index.html'), f('shots/a.png', false), f('docs/guide/start.md')]);
    expect(rows.map((r) => `${'  '.repeat(r.depth)}${r.dir ? `${r.name}/` : r.name}`)).toEqual(['docs/', '  guide/', '    start.md', 'shots/', '  a.png', '  b.png', 'index.html', 'site.css']);
    expect(rows.find((r) => r.name === 'a.png')).toMatchObject({ path: 'shots/a.png', dir: false, text: false });
  });

  it('shows images by data URL and tells pages apart', () => {
    expect(isImagePath('shots/a.PNG')).toBe(true);
    expect(isImagePath('a.svg')).toBe(false);
    expect(imageDataUrl('a.jpg', 'AAAA')).toBe('data:image/jpeg;base64,AAAA');
    expect(imageDataUrl('a.bin', 'AAAA')).toBe('data:application/octet-stream;base64,AAAA');
    expect(isPagePath('project/Main.html')).toBe(true);
    expect(isPagePath('site.css')).toBe(false);
  });

  it('validates rename titles', () => {
    expect(validateTitle('  Main   window ')).toEqual({ title: 'Main window' });
    expect(validateTitle('   ')).toEqual({ error: 'Give it a title.' });
    expect(validateTitle('x'.repeat(201))).toEqual({ error: 'Use at most 200 characters.' });
  });
});

describe('artifact agent', () => {
  const agent = (id: string, extra: Partial<AgentSummary> = {}) => ({ id, artifactId: 'art-1', createdAt: 1, status: 'done', ...extra }) as AgentSummary;

  it('lists the live conversations of the artifact, newest first, and selects the newest by default', () => {
    const of = artifactAgentOf(
      [
        agent('a', { createdAt: 1 }),
        agent('b', { createdAt: 5 }),
        agent('c', { createdAt: 9, artifactId: 'other' }),
      ],
      'art-1',
    );
    expect(of.live.map((a) => a.id)).toEqual(['b', 'a']);
    expect(of.selected?.id).toBe('b');
    expect(of.composing).toBe(false);
    expect(
      artifactAgentOf(
        [
          agent('a', {
            createdAt: 9,
            archived: { at: 1, reason: 'archived-by-user', worktreeRemoved: false },
          }),
          agent('b', { createdAt: 2 }),
        ],
        'art-1',
      ).selected?.id,
    ).toBe('b');
    expect(artifactAgentOf([agent('a', { artifactId: undefined })], 'art-1')).toEqual({
      live: [],
      composing: false,
    });
  });

  it('leaves out a live video export session: it is no conversation tab and takes no room under the cap', () => {
    const chats = Array.from({ length: MAX_LIVE_ARTIFACT_CONVERSATIONS - 1 }, (_, i) =>
      agent(`c${i}`, { createdAt: i }),
    );
    const video = agent('video', { createdAt: 99, status: 'running', purpose: 'video-export' });
    const of = artifactAgentOf([...chats, video], 'art-1', NEW_CONVERSATION);
    expect(of.live.map((a) => a.id)).not.toContain('video');
    expect(of.live).toHaveLength(MAX_LIVE_ARTIFACT_CONVERSATIONS - 1);
    // Room for one more conversation: the composer shows.
    expect(of.composing).toBe(true);
    // Never selected, not even when picked or as the newest.
    expect(artifactAgentOf([...chats, video], 'art-1', 'video').selected?.id).toBe(
      `c${MAX_LIVE_ARTIFACT_CONVERSATIONS - 2}`,
    );
    expect(artifactAgentOf([video], 'art-1')).toEqual({ live: [], composing: false });
  });

  it('keeps the selected conversation while it is live and falls back to the newest otherwise', () => {
    const ended = { at: 1, reason: 'archived-by-user' as const, worktreeRemoved: false };
    const live = [agent('chat', { createdAt: 1 }), agent('plan', { createdAt: 5 })];
    expect(artifactAgentOf(live, 'art-1', 'chat').selected?.id).toBe('chat');
    // Ended (archived), deleted (gone) or another artifact's: the newest.
    expect(
      artifactAgentOf([agent('chat', { createdAt: 1, archived: ended }), live[1]!], 'art-1', 'chat').selected
        ?.id,
    ).toBe('plan');
    expect(artifactAgentOf(live, 'art-1', 'gone').selected?.id).toBe('plan');
    expect(
      artifactAgentOf([...live, agent('x', { createdAt: 9, artifactId: 'other' })], 'art-1', 'x').selected
        ?.id,
    ).toBe('plan');
    // New conversation: nothing selected, the composer shows; at the cap it falls back to the newest.
    expect(artifactAgentOf(live, 'art-1', NEW_CONVERSATION)).toEqual({
      live: [live[1], live[0]],
      composing: true,
    });
    const full = Array.from({ length: MAX_LIVE_ARTIFACT_CONVERSATIONS }, (_, i) =>
      agent(`c${i}`, { createdAt: i }),
    );
    expect(artifactAgentOf(full, 'art-1', NEW_CONVERSATION)).toMatchObject({
      composing: false,
      selected: { id: `c${MAX_LIVE_ARTIFACT_CONVERSATIONS - 1}` },
    });
  });

  it('orders the switcher oldest first, steps through it with wrap-around, and names one to end at the cap', () => {
    const live = artifactAgentOf(
      [
        agent('a', { createdAt: 1, status: 'running' }),
        agent('b', { createdAt: 2, status: 'done' }),
        agent('c', { createdAt: 3 }),
      ],
      'art-1',
    ).live;
    const tabs = conversationTabs(live);
    expect(tabs.map((a) => a.id)).toEqual(['a', 'b', 'c']);
    expect(adjacentConversation(tabs, 'a', 1)?.id).toBe('b');
    expect(adjacentConversation(tabs, 'c', 1)?.id).toBe('a');
    expect(adjacentConversation(tabs, 'a', -1)?.id).toBe('c');
    expect(adjacentConversation(tabs, undefined, 1)?.id).toBe('a');
    expect(adjacentConversation(tabs, undefined, -1)?.id).toBe('c');
    expect(adjacentConversation([], 'a', 1)).toBeUndefined();
    // The oldest that is not on a turn (a is running).
    expect(conversationToEnd(live)?.id).toBe('b');
    expect(conversationToEnd([agent('x', { status: 'running' })])?.id).toBe('x');
  });

  it('knows when it is working', () => {
    expect(['queued', 'starting', 'running', 'needs-permission'].every((s) => isAgentWorking(s as AgentSummary['status']))).toBe(true);
    expect(isAgentWorking('done')).toBe(false);
    expect(isAgentWorking('stopped')).toBe(false);
  });

  it("lists the artifact's conversations for History, newest first, with the versions each wrote", () => {
    const ended = { at: 1, reason: 'archived-by-user' as const, worktreeRemoved: false };
    const versions = [
      { version: 1, ts: 1, author: 'user' },
      { version: 2, ts: 2, author: 'agent:old' },
      { version: 3, ts: 3, author: 'agent:old' },
      { version: 4, ts: 4, author: 'user' },
      { version: 5, ts: 5, author: 'agent:now' },
    ];
    const rows = artifactConversations(
      [agent('now', { createdAt: 9, status: 'running' }), agent('elsewhere', { createdAt: 10, artifactId: 'other' })],
      [agent('old', { createdAt: 2, archived: ended }), agent('mid', { createdAt: 5, archived: ended }), agent('now', { createdAt: 9, archived: ended })],
      'art-1',
      versions,
    );
    expect(rows.map((r) => [r.agent.id, r.state])).toEqual([
      ['now', 'live'],
      ['mid', 'ended'],
      ['old', 'ended'],
    ]);
    expect(rows[0]!.versions).toEqual({ first: 5, last: 5, count: 1 });
    expect(rows[1]!.versions).toBeUndefined();
    expect(conversationVersionsLabel(rows[2]!.versions)).toBe('v2–v3');
    expect(conversationVersionsLabel(rows[0]!.versions)).toBe('v5');
    // Compare: the version before its first write against its last.
    expect(conversationCompare(rows[2]!.versions)).toEqual({ from: 1, to: 3 });
    expect(conversationCompare(rows[0]!.versions)).toEqual({ from: 4, to: 5 });
    expect(conversationCompare({ first: 1, last: 1, count: 1 })).toBeUndefined();
    expect(conversationCompare(undefined)).toBeUndefined();
    expect(artifactConversations([agent('idle', { status: 'done' })], [], 'art-1', [])[0]!.state).toBe(
      'idle',
    );
    // Live ones at the top, even when an ended one is newer.
    expect(
      artifactConversations(
        [agent('older-live', { createdAt: 1 })],
        [agent('newer-ended', { createdAt: 9, archived: ended })],
        'art-1',
        [],
      ).map((r) => r.agent.id),
    ).toEqual(['older-live', 'newer-ended']);
    // A video export session carries the artifact's id but is not one of its conversations.
    expect(
      artifactConversations(
        [agent('chat', { createdAt: 1 }), agent('video', { createdAt: 9, purpose: 'video-export' })],
        [agent('old-video', { createdAt: 5, purpose: 'video-export', archived: ended })],
        'art-1',
        [],
      ).map((r) => r.agent.id),
    ).toEqual(['chat']);
  });
});

describe('point and comment', () => {
  const pin = (n: number, extra: Partial<FeedbackPin> = {}): FeedbackPin => ({ id: `p${n}`, n, text: '', comment: `Comment ${n}`, checked: true, ...extra });

  it('describes where a pin points', () => {
    expect(pinWhere({ page: 'index.html', selector: 'main > section:nth-of-type(2) > h2' })).toBe('index.html › `main > section:nth-of-type(2) > h2`');
    expect(pinWhere({ page: 'a.html', selector: 'p`x`' })).toBe("a.html › `p'x'`");
    expect(pinWhere({ page: 'a.html', tag: 'div', selector: '' })).toBe('a.html › <div>');
    expect(pinWhere({ heading: 'Limits', block: 'list item' })).toBe('Under "Limits" › list item');
    expect(pinWhere({ heading: 'Limits', block: 'heading' })).toBe('Heading "Limits"');
    expect(pinWhere({ block: 'paragraph' })).toBe('Before the first heading › paragraph');
  });

  it('builds one plain-text message from the ticked pins, numbered in marker order', () => {
    const text = buildFeedbackMessage({
      title: 'Pricing',
      version: 5,
      pins: [
        pin(3, { page: 'index.html', selector: 'footer', text: 'Say "hi"\n there', comment: 'Remove\nit.' }),
        pin(1, { page: 'index.html', selector: 'main > section:nth-of-type(2) > h2', text: 'Pricing that scales', comment: 'Make this heading smaller and left-aligned.' }),
        pin(2, { heading: 'Intro', block: 'paragraph', checked: false }),
        pin(4, { comment: '   ' }),
      ],
      text: '  Keep the brand colours. ',
    });
    expect(text).toBe(
      [
        'Feedback on the preview of Pricing (v5):',
        '',
        '1. index.html › `main > section:nth-of-type(2) > h2` ("Pricing that scales"): Make this heading smaller and left-aligned.',
        `2. index.html › \`footer\` ("Say 'hi' there"): Remove it.`,
        '',
        'Keep the brand colours.',
        '',
        'Change the artifact to address each point.',
      ].join('\n'),
    );
  });

  it('sends only the typed text when no pin is ticked, and treats markup as text', () => {
    expect(buildFeedbackMessage({ title: 'T', version: 1, pins: [pin(1, { checked: false })], text: 'hi' })).toBe('hi');
    expect(buildFeedbackMessage({ title: 'T', version: 1, pins: [pin(1, { comment: '<b>bold</b>', heading: 'H', block: 'paragraph' })] })).toContain(': <b>bold</b>\n');
  });

  it('says the width a design pin was made at (Mobile), and nothing for a Fit pin', () => {
    const at = { page: 'index.html', selector: 'main > h2', tag: 'h2', text: 'Pricing' };
    const mobile = buildFeedbackMessage({ title: 'T', version: 2, pins: [pin(1, { ...at, width: previewSizeWidth('mobile') })] });
    expect(mobile).toContain('1. index.html › `main > h2` (at 390px) ("Pricing"): Comment 1');
    expect(previewSizeWidth('fit')).toBeUndefined();
    const fit = buildFeedbackMessage({ title: 'T', version: 2, pins: [pin(1, at)] });
    expect(fit).toContain('1. index.html › `main > h2` ("Pricing"): Comment 1');
    expect(fit).not.toContain('(at ');
  });

  it('reads a Custom size: a width, or width × height, each 240 to 2560', () => {
    expect(parsePreviewDims('1440')).toEqual({ w: 1440 });
    expect(parsePreviewDims(' 375×667 ')).toEqual({ w: 375, h: 667 });
    expect(parsePreviewDims('375x667')).toEqual({ w: 375, h: 667 });
    expect(parsePreviewDims('375 X 667 px')).toEqual({ w: 375, h: 667 });
    for (const bad of ['', 'wide', '100', '3000', '375×99999', '375×', '-375', '37.5']) expect(parsePreviewDims(bad)).toBeNull();
    expect(formatPreviewDims({ w: 375, h: 667 })).toBe('375×667');
    expect(formatPreviewDims({ w: 1440 })).toBe('1440');
  });

  it('lays a size out at its width, or in landscape at its height', () => {
    expect(previewSizeWidth({ size: 'fit', landscape: true })).toBeUndefined();
    expect(previewSizeWidth({ size: 'mobile' })).toBe(390);
    expect(previewSizeWidth({ size: 'mobile', landscape: true })).toBe(844);
    expect(previewSizeWidth({ size: 'desktop', landscape: true })).toBe(900);
    expect(previewSizeWidth({ size: 'custom', custom: { w: 375, h: 667 }, landscape: true })).toBe(667);
    // No height given: the nearest device class's (as a Canvas frame's).
    expect(previewSizeWidth({ size: 'custom', custom: { w: 1440 }, landscape: true })).toBe(900);
    expect(previewSizeWidth({ size: 'custom' })).toBe(1280);
  });

  it('opens a Canvas frame in Preview at its named size, else Custom at its width', () => {
    expect(sizingForWidth(390)).toEqual({ size: 'mobile' });
    expect(sizingForWidth(1000)).toEqual({ size: 'custom', custom: { w: 1000 } });
  });

  it('reads a stored size field by field', () => {
    expect(parsePreviewSizing({ size: 'custom', custom: { w: 375, h: 667 }, landscape: true })).toEqual({ size: 'custom', custom: { w: 375, h: 667 }, landscape: true });
    expect(parsePreviewSizing({ size: 'tablet', custom: { w: 9, h: 'x' }, landscape: 'yes' })).toEqual({ size: 'tablet' });
    expect(parsePreviewSizing({ size: 'custom', custom: { w: 800, h: 5 } })).toEqual({ size: 'custom', custom: { w: 800 } });
    for (const bad of [null, 'mobile', [], { size: 'watch' }]) expect(parsePreviewSizing(bad)).toBeUndefined();
  });

  it('fits a fixed preview size into the pane: centred, scaled down when narrower, never wider', () => {
    expect(frameFit({ w: 1000, h: 600 })).toEqual({ w: 1000, h: 600, scale: 1, left: 0 });
    expect(frameFit({ w: 1000, h: 600 }, 390)).toEqual({ w: 390, h: 600, scale: 1, left: 305 });
    const scaled = frameFit({ w: 720, h: 600 }, 1440);
    expect(scaled).toEqual({ w: 1440, h: 1200, scale: 0.5, left: 0 });
    expect(scaled.w * scaled.scale).toBeLessThanOrEqual(720);
    // Not measured yet: nothing to scale to.
    expect(frameFit({ w: 0, h: 0 }, 390).scale).toBe(1);
  });

  it('cuts snippets and numbers new pins after the highest', () => {
    expect(snippet('  a\n\n b  ')).toBe('a b');
    expect(snippet('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`);
    expect(nextPinNumber([])).toBe(1);
    expect(nextPinNumber([pin(2), pin(5)])).toBe(6);
  });
});

describe('design checks', () => {
  const finding = (extra: Partial<DesignCheckFinding> & Pick<DesignCheckFinding, 'rule'>): DesignCheckFinding => ({ selector: 'main > p.muted', tag: 'p', text: '', ...extra });

  it('words each finding from its rule and numbers', () => {
    expect(findingDetail(finding({ rule: 'contrast', ratio: 2.8, need: 4.5 }))).toBe('Contrast 2.8:1, needs 4.5:1');
    expect(findingDetail(finding({ rule: 'contrast', ratio: 2.1, need: 3 }))).toBe('Contrast 2.1:1, needs 3:1 (large text)');
    expect(findingDetail(finding({ rule: 'alt', tag: 'img' }))).toBe('Alt text missing on this image');
    expect(findingDetail(finding({ rule: 'name', tag: 'button' }))).toBe('Accessible name missing: this button has no text, aria-label or title');
    expect(findingDetail(finding({ rule: 'name', tag: 'input' }))).toBe('Accessible name missing: this field has no label');
    expect(findingDetail(finding({ rule: 'tap-size', tag: 'a', w: 16, h: 16 }))).toBe('Tap target 16×16 px, needs 24×24 px');
    expect(findingDetail(finding({ rule: 'overflow', tag: 'div', w: 2000, by: 1625, viewport: 375 }))).toBe('Overflow: 2000 px wide, 1625 px past the 375 px page');
    expect(findingCounts([finding({ rule: 'alt' }), finding({ rule: 'alt' }), finding({ rule: 'overflow' })])).toEqual({ contrast: 0, alt: 2, name: 0, 'tap-size': 0, overflow: 1 });
  });

  it('Add to feedback makes a pin whose sent message names the selector and the rule', () => {
    const f = finding({ rule: 'contrast', ratio: 2.8, need: 4.5, text: 'Fine   print' });
    const pin: FeedbackPin = { ...findingPin(f, 'index.html'), id: 'p1', n: 1, checked: true };
    expect(pin).toMatchObject({ page: 'index.html', selector: 'main > p.muted', tag: 'p', text: 'Fine print', comment: 'Contrast 2.8:1, needs 4.5:1.' });
    expect(buildFeedbackMessage({ title: 'Pricing', version: 2, pins: [pin] })).toBe(
      ['Feedback on the preview of Pricing (v2):', '', '1. index.html › `main > p.muted` ("Fine print"): Contrast 2.8:1, needs 4.5:1.', '', 'Change the artifact to address this point.'].join('\n'),
    );
  });
});

describe('variations (artifacts.md › Variations)', () => {
  const paths = (...p: string[]) => p.map((path) => ({ path }));

  it('variantsOf: folders with an index.html and single .html / .jsx pages under variants/, by name; the README when there is one', () => {
    const files = paths(
      'index.html',
      'site.css',
      'variants/bold/index.html',
      'variants/bold/README.md',
      'variants/bold/hero.png',
      'variants/calm/index.html',
      'variants/react.jsx',
      'variants/react/README.md',
      'variants/notes/README.md',
      'variants/plain.html',
      'variants/readme.txt',
      'pages/variants/x/index.html',
    );
    expect(variantsOf(files)).toEqual([
      { name: 'bold', page: 'variants/bold/index.html', previewPath: 'variants/bold/index.html', react: false, files: ['variants/bold/README.md', 'variants/bold/hero.png', 'variants/bold/index.html'], readme: 'variants/bold/README.md' },
      { name: 'calm', page: 'variants/calm/index.html', previewPath: 'variants/calm/index.html', react: false, files: ['variants/calm/index.html'] },
      { name: 'plain', page: 'variants/plain.html', previewPath: 'variants/plain.html', react: false, files: ['variants/plain.html'] },
      { name: 'react', page: 'variants/react.jsx', previewPath: 'variants/react.jsx.html', react: true, files: ['variants/react.jsx', 'variants/react/README.md'], readme: 'variants/react/README.md' },
    ]);
    // No variants/ files: none (the Variations view stays hidden).
    expect(variantsOf(paths('index.html', 'about.html', 'variants.html'))).toEqual([]);
    // A folder's index.html wins over a single file of the same name.
    expect(variantsOf(paths('variants/a.html', 'variants/a/index.html'))[0]).toMatchObject({ page: 'variants/a/index.html', files: ['variants/a.html', 'variants/a/index.html'] });
    // Numbered names sort as numbers.
    expect(variantsOf(paths('variants/v10/index.html', 'variants/v2/index.html')).map((v) => v.name)).toEqual(['v2', 'v10']);
  });

  it('variationsPrompt: the template after what is typed, with the part to replace located', () => {
    const p = variationsPrompt('index.html');
    expect(p.text).toBe('Make 3 distinct variations of index.html exploring <what to explore>. Keep index.html as it is.');
    expect(p.text.slice(...p.select)).toBe('<what to explore>');
    const q = variationsPrompt('App.jsx', 'Dark mode first.  ');
    expect(q.text.startsWith('Dark mode first.\n\nMake 3 distinct variations of App.jsx exploring ')).toBe(true);
    expect(q.text.slice(...q.select)).toBe('<what to explore>');
  });

  it('variantBlurb: the first line of text, without markdown, short', () => {
    expect(variantBlurb('# Bold\n\nBig type, **high** contrast, one `CTA`.\nMore.')).toBe('Big type, high contrast, one CTA.');
    expect(variantBlurb('# Only a heading\n')).toBe('Only a heading');
    expect(variantBlurb('- A list item\n')).toBe('A list item');
    expect(variantBlurb('   \n')).toBe('');
    expect(variantBlurb('x'.repeat(300)).length).toBeLessThanOrEqual(200);
  });

  it('rebaseRefs: relative links keep pointing at the same files from the new place', () => {
    const html = '<link href="../../site.css"><img src="hero.png"><a href="#top"></a><a href="https://x.example/a">x</a><img src="/abs.png"><a href="../../about.html?x=1#y">a</a><img src="../../../out.png">';
    const moved = new Map([['variants/bold/hero.png', 'hero.png']]);
    expect(rebaseRefs(html, 'variants/bold/index.html', 'index.html', moved)).toBe(
      '<link href="site.css"><img src="hero.png"><a href="#top"></a><a href="https://x.example/a">x</a><img src="/abs.png"><a href="about.html?x=1#y">a</a><img src="../../../out.png">',
    );
    // CSS url() and @import; an entry in a folder.
    expect(rebaseRefs("@import '../../base.css'; .h{background:url(bg.png)} .i{background:url( \"../../img/i.svg\" )}", 'variants/b/style.css', 'web/style.css', new Map([['variants/b/bg.png', 'web/bg.png']]))).toBe(
      "@import '../base.css'; .h{background:url(bg.png)} .i{background:url( \"../img/i.svg\" )}",
    );
    // Encoded names resolve to the moved file.
    expect(rebaseRefs('<img src="my%20pic.png">', 'variants/b/index.html', 'index.html', new Map([['variants/b/my pic.png', 'my pic.png']]))).toBe('<img src="my%20pic.png">');
  });

  it('promotePlan: the page over the entry, its other files beside it (not the README), links fixed, the variant deleted, one note', () => {
    const [bold] = variantsOf(paths('index.html', 'site.css', 'variants/bold/index.html', 'variants/bold/README.md', 'variants/bold/hero.png', 'variants/bold/bold.css'));
    const plan = promotePlan({
      entry: 'index.html',
      variant: bold!,
      contents: {
        'variants/bold/index.html': { encoding: 'utf8', data: '<link href="../../site.css"><link href="bold.css"><img src="hero.png">' },
        'variants/bold/hero.png': { encoding: 'base64', data: 'iVBORw0KGgo=' },
        'variants/bold/bold.css': { encoding: 'utf8', data: '.h{background:url(hero.png)}' },
      },
    });
    expect(plan).toEqual({
      files: [
        { path: 'bold.css', encoding: 'utf8', data: '.h{background:url(hero.png)}' },
        { path: 'hero.png', encoding: 'base64', data: 'iVBORw0KGgo=' },
        { path: 'index.html', encoding: 'utf8', data: '<link href="site.css"><link href="bold.css"><img src="hero.png">' },
      ],
      deletes: ['variants/bold/README.md', 'variants/bold/bold.css', 'variants/bold/hero.png', 'variants/bold/index.html'],
      note: 'Used variant bold',
    });
  });

  it("promotePlan: a variant's file never overwrites one of the design's; it gets a free name and the links follow", () => {
    const existing = ['index.html', 'style.css', 'about.html', 'pages/about.html', 'bold-style.css', 'variants/bold/index.html', 'variants/bold/style.css', 'variants/bold/pages/about.html', 'variants/calm/index.html'];
    const [bold] = variantsOf(paths(...existing));
    const plan = promotePlan({
      entry: 'index.html',
      variant: bold!,
      existing,
      contents: {
        'variants/bold/index.html': { encoding: 'utf8', data: '<link href="../../style.css"><link href="style.css"><a href="pages/about.html">a</a>' },
        'variants/bold/style.css': { encoding: 'utf8', data: 'h1{color:red}' },
        'variants/bold/pages/about.html': { encoding: 'utf8', data: '<link href="../style.css"><link href="../../../style.css">' },
      },
    });
    expect(plan.files).toEqual([
      // The shared style.css stays; bold's own goes beside it (bold-style.css is taken too).
      { path: 'index.html', encoding: 'utf8', data: '<link href="style.css"><link href="bold-style-2.css"><a href="pages/bold-about.html">a</a>' },
      { path: 'pages/bold-about.html', encoding: 'utf8', data: '<link href="../bold-style-2.css"><link href="../style.css">' },
      { path: 'bold-style-2.css', encoding: 'utf8', data: 'h1{color:red}' },
    ]);
    expect(plan.renamed).toEqual(['pages/bold-about.html', 'bold-style-2.css']);
    // Nothing of the design's but the entry is written; the other variant is untouched.
    expect(plan.files.map((f) => f.path).filter((p) => p !== 'index.html' && existing.includes(p))).toEqual([]);
    expect(plan.deletes).toEqual(['variants/bold/index.html', 'variants/bold/pages/about.html', 'variants/bold/style.css']);
    // Case-insensitive like the store; a React design's old entry is not overwritten by an HTML variant either.
    const [h] = variantsOf(paths('App.jsx', 'Index.HTML', 'variants/h/index.html'));
    expect(promotePlan({ entry: 'App.jsx', variant: h!, existing: ['App.jsx', 'Index.HTML', 'variants/h/index.html'], contents: { 'variants/h/index.html': { encoding: 'utf8', data: '<p/>' } } })).toMatchObject({
      files: [{ path: 'h-index.html' }],
      entry: 'h-index.html',
    });
  });

  it('promotePlan: an entry in a folder, a React variant over a React entry, and a variant of the other kind becomes the entry', () => {
    const [calm] = variantsOf(paths('web/home.html', 'variants/calm/index.html'));
    expect(promotePlan({ entry: 'web/home.html', variant: calm!, contents: { 'variants/calm/index.html': { encoding: 'utf8', data: '<link href="../../web/site.css">' } } })).toEqual({
      files: [{ path: 'web/home.html', encoding: 'utf8', data: '<link href="site.css">' }],
      deletes: ['variants/calm/index.html'],
      note: 'Used variant calm',
    });
    const [r] = variantsOf(paths('App.jsx', 'variants/dark.jsx', 'variants/dark/README.md'));
    expect(promotePlan({ entry: 'App.jsx', variant: r!, contents: { 'variants/dark.jsx': { encoding: 'utf8', data: 'export default () => <p/>;' } } })).toEqual({
      files: [{ path: 'App.jsx', encoding: 'utf8', data: 'export default () => <p/>;' }],
      deletes: ['variants/dark.jsx', 'variants/dark/README.md'],
      note: 'Used variant dark',
    });
    const [h] = variantsOf(paths('App.jsx', 'variants/html/index.html'));
    expect(promotePlan({ entry: 'App.jsx', variant: h!, contents: { 'variants/html/index.html': { encoding: 'utf8', data: '<p>x</p>' } } })).toMatchObject({
      files: [{ path: 'index.html', data: '<p>x</p>' }],
      entry: 'index.html',
    });
    // A file that could not be read stops the plan (nothing half-written).
    expect(() => promotePlan({ entry: 'index.html', variant: calm!, contents: {} })).toThrow(/could not be read/);
  });
});

describe('start a design from a reference', () => {
  it('counts a description or any image as a reference, and a sketch makes it a sketch', () => {
    expect(hasReference({ text: '  ', images: 0, sketches: 0 })).toBe(false);
    expect(hasReference({ text: 'A pricing page', images: 0, sketches: 0 })).toBe(true);
    expect(hasReference({ text: '', images: 1, sketches: 0 })).toBe(true);
    expect(referenceFrom({ text: '', images: 1, sketches: 0 })).toBe('reference');
    expect(referenceFrom({ text: '', images: 1, sketches: 1 })).toBe('sketch');
  });

  it('briefs the agent with the description first, then what the images are', () => {
    expect(referenceBrief({ text: ' A pricing page ', images: 0, sketches: 0 })).toBe('Make this design from scratch.\n\nA pricing page');
    const shot = referenceBrief({ text: 'Like this, in our colours', images: 1, sketches: 0 });
    expect(shot).toMatch(/^Make this design: Like this, in our colours\n\nThe attached image is a reference/);
    expect(shot).toMatch(/do not copy logos/);
    const sketch = referenceBrief({ text: '', images: 0, sketches: 2 });
    expect(sketch).toMatch(/^Make this design from the attached reference\.\n\nThe attached sketches are wireframes\. Follow the layout/);
    expect(referenceBrief({ text: '', images: 2, sketches: 1 })).toMatch(/sketch is a wireframe and the other images are references/);
  });

  it('derives the title of a design created without one: the first clause of the description, else the first image', () => {
    expect(derivedDesignTitle('A pricing page: three plans side by side')).toBe('A pricing page');
    expect(derivedDesignTitle('  checkout flow for mobile.\nWith Apple Pay')).toBe('Checkout flow for mobile');
    expect(derivedDesignTitle('Landing page - dark, bold')).toBe('Landing page');
    const long = derivedDesignTitle('An onboarding flow with five steps that each show a progress bar and a skip link at the top right');
    expect(long.length).toBeLessThanOrEqual(61);
    expect(long).toMatch(/^An onboarding flow with five steps that each show a\b.*…$/);
    expect(derivedDesignTitle('', ['Screenshot 2026-12-09 at 10.22.33.png'])).toBe('Design from Screenshot 2026-12-09 at 10.22.33');
    expect(derivedDesignTitle('  ', [])).toBe('New design');
  });

  it('keeps Start from images under references/ with safe, unique names', () => {
    expect(
      referencePaths([
        { name: 'shot.png', mediaType: 'image/png' },
        { name: 'shot.png', mediaType: 'image/png' },
        { mediaType: 'image/jpeg' },
        { name: 'my:mock?.webp', mediaType: 'image/webp' },
        { name: 'CON.png', mediaType: 'image/png' },
        { name: 'sketch', mediaType: 'image/png' },
      ]),
    ).toEqual(['references/shot.png', 'references/shot-2.png', 'references/reference-3.jpg', 'references/my-mock-.webp', 'references/reference-5.png', 'references/sketch.png']);
    expect(referencesNote(['references/a.png'])).toMatch(/^The image is also saved in this design's files \(references\/a\.png\)/);
    expect(referencesNote(['references/a.png', 'references/b.png'])).toMatch(/images are also saved .*look at them again/);
  });

  it('names the whiteboard design and points its agent at the whiteboard id', () => {
    expect(designFromWhiteboardTitle('Checkout')).toBe('Checkout design');
    expect(designFromWhiteboardTitle('x'.repeat(200))).toHaveLength(200);
    const brief = whiteboardBrief({ id: 'wb-1', title: 'Checkout' });
    expect(brief).toContain('"Checkout" (artifact id wb-1)');
    expect(brief).toContain('artifacts_read (id wb-1)');
    expect(brief).toMatch(/wireframe/);
  });
});

describe('styles and variables', () => {
  const css = [
    ':root {',
    '  --accent: #7AA2F7;',
    '  --ink: rgb(230, 232, 235);',
    '}',
    '/* #123456 in a comment is not a colour */',
    '#hero { color: var(--accent); background: #0e1013; padding: 16px 24px; border-radius: 10px; }',
    'h1, h2 { font-family: "Inter", sans-serif; font-size: 24px; font-weight: bold; line-height: 32px; color: #7aa2f7; }',
    '@media (max-width: 600px) { h1 { font: 600 20px/28px Inter, sans-serif; margin: 0 0 8px; } }',
    '.card { border: 1px solid hsl(0, 0%, 100%); border-radius: 10px 6px; gap: 8px; }',
  ].join('\n');
  const html = [
    '<!doctype html><html><head><link rel="stylesheet" href="styles.css">',
    '<style>.badge { color: #FFF; font-size: 12px; } a[href="#add"] { color: rgba(0, 0, 0, 0.5); }</style>',
    '</head><body>',
    '<a href="#add" style="color: #7AA2F7; font-size: 13px; font-family: Inter">Add</a>',
    '<p>Not a colour: #fff in body text</p>',
    '</body></html>',
  ].join('\n');
  const about = '<html><head><link rel="stylesheet" href="./styles.css"></head><body><h2 style="color:#7aa2f7">About</h2></body></html>';
  const jsx = "export default () => <div style={{ color: '#7AA2F7', fontSize: 14, padding: 12 }}><a href=\"#fff\">x</a></div>;";
  const files: StyleFile[] = [
    { path: 'styles.css', text: css },
    { path: 'index.html', text: html },
    { path: 'about.html', text: about },
    { path: 'Card.jsx', text: jsx },
    { path: 'logo.png', text: '#7AA2F7' },
  ];

  it('reads colour literals as one key: hex in any case and length, rgb(), hsl()', () => {
    expect(colourKey('#fff')).toBe('#FFFFFF');
    expect(colourKey('#7aa2f7ff')).toBe('#7AA2F7');
    expect(colourKey('rgb(122, 162, 247)')).toBe('#7AA2F7');
    expect(colourKey('rgb(0 0 0 / 50%)')).toBe('#00000080');
    expect(colourKey('rgba(0, 0, 0, 0.5)')).toBe('#00000080');
    expect(colourKey('hsl(0, 0%, 100%)')).toBe('#FFFFFF');
    expect(colourKey('hsl(120deg 100% 25%)')).toBe('#008000');
    expect(colourKey('red')).toBeNull();
    expect(colourKey('rgb(var(--x))')).toBeNull();
  });

  it('finds the :root variables, their declarations and how often var() uses them', () => {
    const { vars } = scanDesignStyles(files);
    expect(vars.map((v) => [v.name, v.value, v.uses])).toEqual([
      ['--accent', '#7AA2F7', 1],
      ['--ink', 'rgb(230, 232, 235)', 0],
    ]);
    const d = vars[0]!.decls[0]!;
    expect(css.slice(d.start, d.end)).toBe('#7AA2F7');
  });

  it('counts written-out colours across HTML, CSS and JSX, grouped by hex, skipping ids, anchors, comments and page text', () => {
    const { colours } = scanDesignStyles(files);
    const accent = colours.find((c) => c.key === '#7AA2F7')!;
    // styles.css h1 (1), index.html style attr (1), about.html (1), Card.jsx (1); the :root value is the variable's, not a use.
    expect(accent.count).toBe(4);
    expect(accent.files).toEqual([
      { path: 'about.html', count: 1 },
      { path: 'Card.jsx', count: 1 },
      { path: 'index.html', count: 1 },
      { path: 'styles.css', count: 1 },
    ]);
    expect(Object.fromEntries(colours.map((c) => [c.key, c.count]))).toEqual({ '#7AA2F7': 4, '#FFFFFF': 2, '#0E1013': 1, '#00000080': 1 });
    for (const o of accent.occurrences) expect(colourKey(files.find((f) => f.path === o.path)!.text.slice(o.start, o.end))).toBe('#7AA2F7');
  });

  it('lists text style combinations, spacing and radii with counts', () => {
    const s = scanDesignStyles(files);
    expect(s.textStyles.map((t) => [textStyleLabel(t), t.count])).toEqual([
      ['12px', 1],
      ['14px', 1],
      ['Inter · 13px', 1],
      ['Inter · 20px/28px · 600', 1],
      ['Inter · 24px/32px · 700', 1],
    ]);
    expect(s.spacing).toEqual([
      { value: '8px', count: 2 },
      { value: '12px', count: 1 },
      { value: '16px', count: 1 },
      { value: '24px', count: 1 },
    ]);
    expect(s.radii).toEqual([
      { value: '10px', count: 2 },
      { value: '6px', count: 1 },
    ]);
  });

  it('edits a variable in every :root that declares it, as the changed files only', () => {
    const page = { path: 'other.html', text: '<style>:root{--accent:#111111}</style>' };
    const out = applyVariableEdits([...files, page], { '--accent': '#FF0000', '--missing': '#000' });
    expect(out.map((f) => f.path)).toEqual(['styles.css', 'other.html']);
    expect(out[0]!.text).toContain('--accent: #FF0000;');
    expect(out[0]!.text.replace('#FF0000', '#7AA2F7')).toBe(css);
    expect(out[1]!.text).toBe('<style>:root{--accent:#FF0000}</style>');
    expect(applyVariableEdits(files, { '--accent': '#7AA2F7' })).toEqual([]);
    expect(validVariableValue('#fff; color: red')).toMatch(/One CSS value/);
    expect(validVariableValue(' #fff ')).toBeNull();
  });

  it('an override inside @media keeps its value: the edit goes to the top-level :root only, and the base value is shown', () => {
    const themed = ':root { --bg: #FFFFFF; }\n@media (prefers-color-scheme: dark) { :root { --bg: #0E1013; } }\nbody { background: var(--bg); }';
    const darkFirst = '@media (prefers-color-scheme: dark) { :root { --bg: #0E1013; } }\n:root { --bg: #FFFFFF; }';
    const bg = scanDesignStyles([{ path: 'styles.css', text: themed }]).vars[0]!;
    expect(bg.value).toBe('#FFFFFF');
    expect(bg.decls.map((d) => d.conditional)).toEqual([false, true]);
    expect(scanDesignStyles([{ path: 'styles.css', text: darkFirst }]).vars[0]!.value).toBe('#FFFFFF');
    expect(applyVariableEdits([{ path: 'styles.css', text: themed }], { '--bg': '#F5F5F5' })).toEqual([{ path: 'styles.css', text: themed.replace('#FFFFFF', '#F5F5F5') }]);
    // A new variable never lands only under the media query.
    const plan = makeVariablePlan([{ path: 'styles.css', text: `@media (prefers-color-scheme: dark) { :root { --bg: #0E1013; } }\nh1 { color: #222222; }` }], 'index.html', '#222222', '--ink');
    expect(plan.files[0]!.text).toBe(':root {\n  --ink: #222222;\n}\n\n@media (prefers-color-scheme: dark) { :root { --bg: #0E1013; } }\nh1 { color: var(--ink); }');
  });

  it('a :root inside @layer, @container or a nesting wrapper applies as written; one only under @media is still written', () => {
    const layered = '@layer base { :root { --accent: #7AA2F7; } }\nh1 { color: var(--accent); }';
    const v = scanDesignStyles([{ path: 'styles.css', text: layered }]).vars[0]!;
    expect(v.decls.map((d) => d.conditional)).toEqual([false]);
    expect(applyVariableEdits([{ path: 'styles.css', text: layered }], { '--accent': '#FF0000' })).toEqual([{ path: 'styles.css', text: layered.replace('#7AA2F7', '#FF0000') }]);
    const contained = '@container card (min-width: 1px) { @layer x { :root { --a: #111111; } } }';
    expect(applyVariableEdits([{ path: 'a.css', text: contained }], { '--a': '#222222' })[0]!.text).toContain('--a: #222222;');
    // Under @supports inside @layer: conditional.
    expect(scanDesignStyles([{ path: 'b.css', text: '@layer x { @supports (color: red) { :root { --b: #000; } } }' }]).vars[0]!.decls[0]!.conditional).toBe(true);
    const darkOnly = '@media (prefers-color-scheme: dark) { :root { --x: #000000; } }\n@media print { :root { --x: #FFFFFF; } }';
    expect(applyVariableEdits([{ path: 'c.css', text: darkOnly }], { '--x': '#111111' })).toEqual([{ path: 'c.css', text: darkOnly.replace('#000000', '#111111') }]);
    // A new variable may go in a @layer :root.
    expect(makeVariablePlan([{ path: 'styles.css', text: layered + '\np { color: #222222; }' }], 'index.html', '#222222', '--ink').files[0]!.text).toContain('@layer base { :root {\n  --ink: #222222; --accent');
  });

  it('JSX style objects keep values with commas whole: rgb(), hsl(), shadows and gradients', () => {
    const jsx = "export default () => <p style={{ color: 'rgb(122, 162, 247)', boxShadow: '0 0 1px #fff, 0 1px 2px #000', background: \"linear-gradient(hsl(0, 0%, 100%), #000)\", fontSize: 14 }} />;";
    const s = scanDesignStyles([{ path: 'App.jsx', text: jsx }]);
    expect(Object.fromEntries(s.colours.map((c) => [c.key, c.count]))).toEqual({ '#FFFFFF': 2, '#000000': 2, '#7AA2F7': 1 });
    expect(s.textStyles.map((t) => t.size)).toEqual(['14px']);
    const files = [{ path: 'App.jsx', text: 'const css = `:root { --a: #fff; }`;\n' + jsx }];
    const plan = makeVariablePlan(files, 'App.jsx', '#FFFFFF', '--paper');
    expect(plan.replaced).toBe(2);
    expect(plan.files[0]!.text).toContain("boxShadow: '0 0 1px var(--paper), 0 1px 2px #000'");
    expect(plan.files[0]!.text).toContain('linear-gradient(var(--paper), #000)');
  });

  it('an SVG with uses declares the variable inside its own <svg> element, so it stays one well-formed document', () => {
    const page = { path: 'index.html', text: '<link rel="stylesheet" href="styles.css"><img src="logo.svg">' };
    const sheet = { path: 'styles.css', text: ':root{--a:#111}' };
    const logo = { path: 'logo.svg', text: '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><path style="fill:#222222" d="M0 0h1v1z"/></svg>' };
    const plan = makeVariablePlan([page, sheet, logo], 'index.html', '#222222', '--ink');
    expect(plan.replaced).toBe(1);
    expect(plan.declaredIn).toEqual(['styles.css', 'logo.svg']);
    const svg = plan.files.find((f) => f.path === 'logo.svg')!.text;
    expect(svg).toBe('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><style>:root { --ink: #222222; }</style><path style="fill:var(--ink)" d="M0 0h1v1z"/></svg>');
    // One root element: nothing before <svg> but the prolog, nothing after </svg>.
    expect(svg.replace(/^<\?xml[^>]*\?>\s*/, '')).toMatch(/^<svg\b[\s\S]*<\/svg>$/);
    // No stylesheet at all, an existing <style>, and a self-closing <svg/>.
    const styled = { path: 'a.svg', text: '<svg><style>circle{fill:#222222}</style><circle/></svg>' };
    const bare = { path: 'b.svg', text: '<svg style="color:#222222"/>' };
    const only = makeVariablePlan([styled, bare], 'a.svg', '#222222', '--ink');
    expect(only.files.map((f) => f.text)).toEqual(['<svg><style>\n:root { --ink: #222222; }\ncircle{fill:var(--ink)}</style><circle/></svg>', '<svg style="color:var(--ink)"><style>:root { --ink: #222222; }</style></svg>']);
  });

  it('a stylesheet loaded by a page that does not load the declaring sheet declares the variable too', () => {
    const files = [
      { path: 'index.html', text: '<link rel="stylesheet" href="a.css"><link rel="stylesheet" href="shared.css">' },
      { path: 'about.html', text: '<link rel="stylesheet" href="b.css">' },
      { path: 'a.css', text: ':root{--x:#111} h1{color:#222222}' },
      { path: 'b.css', text: 'h2{color:#222222}' },
      { path: 'shared.css', text: 'h3{color:#222222}' },
    ];
    const plan = makeVariablePlan(files, 'index.html', '#222222', '--ink');
    expect(plan.replaced).toBe(3);
    // shared.css is only loaded next to a.css: one declaration there is enough.
    expect(plan.declaredIn).toEqual(['a.css', 'b.css']);
    expect(plan.files.find((f) => f.path === 'b.css')!.text).toBe(':root {\n  --ink: #222222;\n}\n\nh2{color:var(--ink)}');
  });

  it("a React design declares a new variable in its component's :root, never in a stylesheet it does not load", () => {
    const files = [
      { path: 'App.jsx', text: 'export default () => <style>{`:root{--a:#fff} .x{color:#222222}`}</style>;' },
      { path: 'notes.css', text: 'p{}' },
    ];
    expect(makeVariableMode(files, 'App.jsx')).toBe('direct');
    const plan = makeVariablePlan(files, 'App.jsx', '#222222', '--ink');
    expect(plan.declaredIn).toEqual(['App.jsx']);
    expect(plan.files).toEqual([{ path: 'App.jsx', text: 'export default () => <style>{`:root{\n  --ink: #222222;--a:#fff} .x{color:var(--ink)}`}</style>;' }]);
  });

  it('reads colours only where they are CSS: not plain scripts, not script code in a component, not url(#fragment)', () => {
    const s = scanDesignStyles([
      { path: 'app.js', text: "ctx.fillStyle = '#0E1013'; new Chart(el, { data: { backgroundColor: '#0E1013' } });" },
      { path: 'App.jsx', text: "document.querySelector('#add');\nconst c = '#0E1013';\nexport default () => <><style>{`.x { color: #0E1013; }`}</style><p style={{ color: '#0E1013' }} /></>;" },
      { path: 'icons.css', text: '.icon { fill: url(#add); stroke: url("#bad") #0E1013; }' },
    ]);
    expect(s.colours.map((c) => [c.key, c.files])).toEqual([
      [
        '#0E1013',
        [
          { path: 'App.jsx', count: 2 },
          { path: 'icons.css', count: 1 },
        ],
      ],
    ]);
  });

  it('refuses a value that would break the file it is written into', () => {
    expect(validVariableValue('#fff /*')).toMatch(/comments/);
    expect(validVariableValue('#fff`')).toMatch(/One CSS value/);
    expect(validVariableValue('a\\62')).toMatch(/One CSS value/);
    expect(validVariableValue('"Inter, sans-serif')).toBe('Close every quote and bracket.');
    expect(validVariableValue('rgb(0 0 0')).toBe('Close every quote and bracket.');
    expect(validVariableValue('"Inter", sans-serif')).toBeNull();
    expect(validVariableValue('calc(100% - (2 * 8px))')).toBeNull();
  });

  it('Make a variable replaces exactly the counted uses and declares the variable once', () => {
    const plan = makeVariablePlan(files, 'index.html', '#7AA2F7', '--brand');
    expect(plan.replaced).toBe(4);
    expect(plan.declaredIn).toEqual(['styles.css']);
    const after = files.map((f) => plan.files.find((x) => x.path === f.path) ?? f);
    const scan = scanDesignStyles(after);
    expect(scan.colours.find((c) => c.key === '#7AA2F7')).toBeUndefined();
    const brand = scan.vars.find((v) => v.name === '--brand')!;
    expect(brand.decls).toHaveLength(1);
    expect(brand.value).toBe('#7AA2F7');
    expect(brand.uses).toBe(4);
    const all = after.map((f) => f.text).join('\n');
    expect(all.match(/--brand:/g)).toHaveLength(1);
    expect(all.match(/var\(--brand\)/g)).toHaveLength(4);
    // The rest is untouched: the other colours, the anchor and the png.
    expect(scan.colours.find((c) => c.key === '#FFFFFF')!.count).toBe(2);
    expect(plan.files.map((f) => f.path).sort()).toEqual(['Card.jsx', 'about.html', 'index.html', 'styles.css']);
    expect(after.find((f) => f.path === 'Card.jsx')!.text).toContain('<a href="#fff">');
    expect(after.find((f) => f.path === 'styles.css')!.text.startsWith(':root {\n  --brand: #7AA2F7;\n  --accent')).toBe(true);
  });

  it('Make a variable without a stylesheet declares it in each page that uses the colour', () => {
    const pages: StyleFile[] = [
      { path: 'index.html', text: '<html><head><style>body { color: #222; }</style></head><body></body></html>' },
      { path: 'about.html', text: '<html><head></head><body><p style="color: #222222">x</p></body></html>' },
    ];
    const plan = makeVariablePlan(pages, 'index.html', '#222222', '--text');
    expect(plan.replaced).toBe(2);
    expect(plan.declaredIn).toEqual(['index.html', 'about.html']);
    expect(plan.files[0]!.text).toBe('<html><head><style>\n:root { --text: #222222; }\nbody { color: var(--text); }</style></head><body></body></html>');
    expect(plan.files[1]!.text).toBe('<html><head><style>:root { --text: #222222; }</style>\n</head><body><p style="color: var(--text)">x</p></body></html>');
    // A colour the design does not use yet (from the design rules): declared, nothing replaced.
    const only = makeVariablePlan(files, 'index.html', '#F2C078', '--warn');
    expect(only).toMatchObject({ replaced: 0, declaredIn: ['styles.css'] });
  });

  it('asks the agent for a Tailwind React design, and names new variables safely', () => {
    expect(makeVariableMode(files, 'index.html')).toBe('direct');
    expect(makeVariableMode([{ path: 'App.jsx', text: '<div className="text-[#7AA2F7]" />' }], 'App.jsx')).toBe('agent');
    expect(makeVariableMode([{ path: 'App.jsx', text: 'const css = `\n:root { --a: #fff; }`;' }], 'App.jsx')).toBe('direct');
    expect(variableName('brand-blue')).toEqual({ name: '--brand-blue' });
    expect(variableName('--accent', ['--accent'])).toEqual({ error: '--accent already exists.' });
    expect(variableName('1x')).toHaveProperty('error');
    expect(variableName('a;b')).toHaveProperty('error');
  });

  it('reads the design rules colours, the ones the design does not use, and the values that differ', () => {
    const rules = rulesColours('Accent `#7AA2F7` (selectable: `#7FC8A9`)\n- `--accent: #7AA2F8;` the brand blue\nStatus: needs-you amber `#F2C078`, ground #0E1013');
    expect(rules).toEqual([
      { key: '#7AA2F7', label: 'Accent' },
      { key: '#7FC8A9', label: 'selectable' },
      { key: '#7AA2F8', name: '--accent', label: '--accent' },
      { key: '#F2C078', label: 'needs you amber' },
      { key: '#0E1013', label: 'ground' },
    ]);
    const cmp = compareWithRules(scanDesignStyles(files), rules);
    expect(cmp.unused.map((r) => r.key)).toEqual(['#7FC8A9', '#7AA2F8', '#F2C078']);
    expect(cmp.differs).toEqual({ '--accent': '#7AA2F8' });
  });

  it('offers the variables and the text style that match a selection', () => {
    const s = scanDesignStyles(files);
    expect(variablesForColour(s, 'rgb(122, 162, 247)')).toEqual(['--accent']);
    expect(variablesForColour(s, 'rgb(1, 2, 3)')).toEqual([]);
    expect(textStyleFor(s, { fontFamily: 'Inter, sans-serif', fontSize: '24px', fontWeight: '700', lineHeight: '32px' })).toMatchObject({ size: '24px', weight: '700' });
    expect(textStyleFor(s, { fontFamily: 'Inter, sans-serif', fontSize: '24px', fontWeight: '400', lineHeight: '32px' })).toBeUndefined();
  });
});

describe('History and Compare stepping', () => {
  // Newest first, as artifacts.get lists them; v3 was pruned.
  const versions = [{ version: 5 }, { version: 4 }, { version: 2 }, { version: 1 }];

  it('adjacentVersion steps over gaps and stops at either end', () => {
    expect(adjacentVersion(versions, 4, -1)).toBe(2);
    expect(adjacentVersion(versions, 2, 1)).toBe(4);
    expect(adjacentVersion(versions, 5, 1)).toBeUndefined();
    expect(adjacentVersion(versions, 1, -1)).toBeUndefined();
    expect(adjacentVersion(versions, 3, 1)).toBeUndefined();
  });

  it('stepCompareSides moves both saved sides, keeps a draft side, and refuses past an end', () => {
    expect(stepCompareSides({ from: 2, to: 4 }, versions, 1)).toEqual({ from: 4, to: 5 });
    expect(stepCompareSides({ from: 4, to: 2 }, versions, -1)).toEqual({ from: 2, to: 1 });
    expect(stepCompareSides({ from: 4, to: 5 }, versions, 1)).toBeNull();
    expect(stepCompareSides({ from: 4, to: 'draft' }, versions, -1)).toEqual({ from: 2, to: 'draft' });
    expect(stepCompareSides({ from: 'draft', to: 'draft' }, versions, -1)).toBeNull();
  });

  it('restorableSide is the past saved side, From first', () => {
    expect(restorableSide({ from: 2, to: 5 }, 5)).toBe(2);
    expect(restorableSide({ from: 5, to: 2 }, 5)).toBe(2);
    expect(restorableSide({ from: 1, to: 2 }, 5)).toBe(1);
    expect(restorableSide({ from: 5, to: 'draft' }, 5)).toBeUndefined();
  });

  it('kept versions (ADR 0051): the count per kind, older ones gone, and Compare sides no longer kept', () => {
    expect(versionsKeptFor('design', 5)).toBe(5);
    expect(versionsKeptFor('design', 'all')).toBeUndefined();
    expect(versionsKeptFor('doc', undefined)).toBe(50);
    expect(versionsKeptFor('board', 500)).toBe(200);
    expect(versionsKeptFor('board', 'all')).toBe(200);
    expect(versionsKeptFor('board', 30)).toBe(30);
    const kept = [8, 7, 6, 5, 4].map((version) => ({ version }));
    expect(olderVersionsGone(kept)).toBe(true);
    expect(olderVersionsGone([{ version: 2 }, { version: 1 }])).toBe(false);
    expect(olderVersionsGone([])).toBe(false);
    expect(goneCompareSides({ from: 3, to: 8 }, kept, 8)).toEqual([3]);
    expect(goneCompareSides({ from: 'draft', to: 9 }, kept, 9)).toEqual([]);
    expect(goneCompareSides({ from: 2, to: 2 }, kept, 8)).toEqual([2]);
    // An unreadable list knows of nothing gone.
    expect(goneCompareSides({ from: 3, to: 8 }, [], 8)).toEqual([]);
    expect(notKeptMessage(3, 5)).toBe('v3 is no longer kept: oIDE keeps the newest 5 versions of each artifact.');
    expect(isNotKeptMessage('v3 of Landing is no longer kept: oIDE keeps the newest 5 versions of each artifact.')).toBe(true);
    expect(isNotKeptMessage("Couldn't load v3: Unknown artifact file index.html")).toBe(false);
  });
});
