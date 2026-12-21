import { describe, expect, it } from 'vitest';
import {
  FEATURE_SECTIONS,
  guideQueryWords,
  guideSections,
  missingFeatureSections,
  namedCommands,
  OideGuideInput,
  ORCHESTRATOR_GUIDE_TOOLS,
  ORCHESTRATOR_PLANNING_RULES,
  orchestratorContract,
  parseFeatureFile,
  ProjectStatusInput,
  searchGuide,
} from './index.js';

const FILE = `---
id: design
title: Designs
summary: A design, in HTML or React.
areas: [artifacts]
screens: [artifacts]
commands: [artifacts.create, artifacts.planBoard]
tools: [artifact_agent_start]
stations: []
guide: [screens/artifacts.md#designs]
---

# Designs

## What it is
A page. Create it with \`artifacts.create\`; the brief can live in \`.oide/checks.json\`.

## When not to use it
x
`;

describe('feature files', () => {
  it('parses the front matter and the body', () => {
    const f = parseFeatureFile(FILE.replace(/\n/g, '\r\n'));
    expect(f.meta).toEqual({
      id: 'design',
      title: 'Designs',
      summary: 'A design, in HTML or React.',
      areas: ['artifacts'],
      screens: ['artifacts'],
      commands: ['artifacts.create', 'artifacts.planBoard'],
      tools: ['artifact_agent_start'],
      stations: [],
      guide: ['screens/artifacts.md#designs'],
    });
    expect(f.body.startsWith('# Designs')).toBe(true);
  });

  it('refuses a file without front matter, a missing key or a list that is not one', () => {
    expect(() => parseFeatureFile('# Designs')).toThrow(/no front matter/);
    expect(() => parseFeatureFile(FILE.replace('stations: []\n', ''))).toThrow(/missing stations/);
    expect(() => parseFeatureFile(FILE.replace('tools: [artifact_agent_start]', 'tools: artifact_agent_start'))).toThrow(/not a \[list\]/);
  });

  it('names the sections a file lacks, and the command-shaped names its text uses (not file names)', () => {
    const { body } = parseFeatureFile(FILE);
    expect(missingFeatureSections(body)).toEqual(FEATURE_SECTIONS.slice(2));
    expect(namedCommands(body, new Set(['artifacts', 'checks']))).toEqual(['artifacts.create']);
  });
});

describe('guide search', () => {
  const sections = [
    ...guideSections('guide', 'worktrees-and-review.md', '# Worktrees and review\nIntro.\n\n## The verification gate\nWhen an agent submits, the gate runs its checks and a reviewer.\n\n```\n# not a heading\n```\n'),
    ...guideSections('feature', 'autopilot', '---\nid: autopilot\n---\n# Autopilot\n\n## What it is\nStarts approved cards; the gate verifies each one.'),
  ];

  it('splits pages at headings with the heading trail, front matter and code fences left out of the headings', () => {
    expect(sections.map((s) => s.heading)).toEqual(['Worktrees and review', 'Worktrees and review › The verification gate', 'Autopilot › What it is']);
    expect(sections[1]!.text).toContain('# not a heading');
  });

  it('finds the section where every word occurs, the heading first, ignoring words like "how does it work"', () => {
    expect(guideQueryWords('How does the gate work?')).toEqual(['gate']);
    const hits = searchGuide(sections, 'How does the gate work?');
    expect(hits[0]).toMatchObject({ source: 'guide', ref: 'worktrees-and-review.md', heading: 'Worktrees and review › The verification gate' });
    expect(hits).toHaveLength(2);
    expect(searchGuide(sections, 'gate reviewer')).toHaveLength(1);
    expect(searchGuide(sections, 'kubernetes')).toEqual([]);
  });
});

describe('inputs', () => {
  it('takes feature or search, and projectId or artifactId, not both', () => {
    expect(OideGuideInput.safeParse({}).success).toBe(true);
    expect(OideGuideInput.safeParse({ feature: 'design' }).success).toBe(true);
    expect(OideGuideInput.safeParse({ feature: 'design', search: 'gate' }).success).toBe(false);
    expect(OideGuideInput.safeParse({ other: 1 }).success).toBe(false);
    expect(ProjectStatusInput.safeParse({ projectId: 'p1' }).success).toBe(true);
    expect(ProjectStatusInput.safeParse({ projectId: 'p1', artifactId: 'a1' }).success).toBe(false);
  });
});

describe('the contract composes workflows', () => {
  const contract = orchestratorContract({ presentation: 'drive', confirmSeconds: 5 });

  it('has the propose-first, lightest-workflow, build-on-existing, re-plan and guide-not-lecture rules', () => {
    expect(Object.keys(ORCHESTRATOR_PLANNING_RULES)).toEqual(['proposeFirst', 'lightest', 'buildOnExisting', 'replan', 'answerQuestions', 'trackPlan', 'guideNotLecture']);
    expect(contract).toContain('## How you plan');
    for (const rule of Object.values(ORCHESTRATOR_PLANNING_RULES)) expect(contract).toContain(`- ${rule}`);
    expect(contract).toMatch(/first propose a short plan: the oIDE features you will use and why/);
    expect(contract).toMatch(/Choose the lightest workflow that does the job well[^\n]*Say what you are leaving out and why/);
    expect(contract).toMatch(/project_status[^\n]*build on it/);
    expect(contract).toMatch(/Re-plan when an answer, a review verdict or a failure changes the picture, and say so/);
    expect(contract).toMatch(/"just do it", run the plan/);
    expect(contract).toMatch(/A question about oIDE[^\n]*is answered, not turned into a workflow/);
  });

  it('points it at oide_guide and project_status', () => {
    expect(ORCHESTRATOR_GUIDE_TOOLS).toEqual({ guide: 'oide_guide', status: 'project_status' });
    expect(contract).toContain('`oide_guide`');
    expect(contract).toContain('`project_status`');
  });
});
