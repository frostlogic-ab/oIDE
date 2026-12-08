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
  designPageUrl,
  promotePlan,
  rebaseRefs,
  variantBlurb,
  variantsOf,
  variationsPrompt,
  isAgentWorking,
  nextPinNumber,
  pinWhere,
  previewSizeWidth,
  snippet,
  type FeedbackPin,
  authorLabel,
  baseName,
  canOpenClaudeLink,
  canUpdateFromLink,
  contentForDiff,
  entryCandidates,
  fileTree,
  filterArtifacts,
  imageDataUrl,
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
    expect(importLinkError('https://example.com/a')).toBe('Only https links on claude.ai can be imported.');
    expect(importLinkError('nope')).toBe('Not a valid link.');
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

  it('designPageUrl: another page beside the entry, each segment encoded', () => {
    expect(designPageUrl('oide-artifact://a1/index.html', 'variants/bold/index.html')).toBe('oide-artifact://a1/variants/bold/index.html');
    expect(designPageUrl('oide-artifact://a%20b/project/Main%20page.html', 'variants/my page/index.html')).toBe('oide-artifact://a%20b/variants/my%20page/index.html');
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
