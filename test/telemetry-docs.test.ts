import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TELEMETRY_EVENT_NAMES } from '../packages/protocol/src/index.js';
import { TELEMETRY_EVENT_SECTIONS } from '../packages/protocol/src/telemetry/catalogue.js';

const page = readFileSync(
  fileURLToPath(new URL('../docs/wiki/pages/telemetry.md', import.meta.url)),
  'utf8',
);
const EVENTS_DIR = new URL('../packages/protocol/src/telemetry/events/', import.meta.url);

/** A `### <Title> (`events/<file>.ts`)` subsection of the Event catalogue and the events its table lists. */
interface Subsection {
  heading: string;
  file: string;
  events: string[];
}

/** The section subsections of `## Event catalogue`, in page order. */
function catalogueSubsections(): Subsection[] {
  const start = page.indexOf('\n## Event catalogue\n');
  const end = page.indexOf('\n## ', start + 1);
  const out: Subsection[] = [];
  let current: Subsection | null = null;
  for (const line of page.slice(start, end).split('\n')) {
    if (line.startsWith('### ')) {
      const m = /^### .+ \(`events\/([a-z-]+)\.ts`\)$/.exec(line);
      current = m ? { heading: line, file: m[1]!, events: [] } : null;
      if (current) out.push(current);
      continue;
    }
    const row = /^\| `([a-z0-9_]+)` \|/.exec(line);
    if (row && current) current.events.push(row[1]!);
  }
  return out;
}

/** The section file (`events/<file>.ts`, without `.ts`) of each entry in `TELEMETRY_EVENT_SECTIONS`. */
async function sectionFiles(): Promise<string[]> {
  const files = readdirSync(EVENTS_DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const fileOf = new Map<object, string>();
  for (const f of files) {
    const mod = (await import(new URL(f.replace(/\.ts$/, '.js'), EVENTS_DIR).href)) as Record<string, unknown>;
    for (const value of Object.values(mod)) {
      if (value && typeof value === 'object') fileOf.set(value, f.replace(/\.ts$/, ''));
    }
  }
  return TELEMETRY_EVENT_SECTIONS.map((section, i) => {
    const file = fileOf.get(section);
    if (!file) throw new Error(`TELEMETRY_EVENT_SECTIONS[${i}] is not exported by any file in telemetry/events/`);
    return file;
  });
}

/** CLAUDE.md: every telemetry event is documented on the wiki page in the same change. */
describe('telemetry docs', () => {
  it('docs/wiki/pages/telemetry.md lists every catalogue event', () => {
    const missing = TELEMETRY_EVENT_NAMES.filter((n) => !page.includes(`\`${n}\``));
    expect(missing).toEqual([]);
  });

  it('has one Event catalogue subsection per section file, in TELEMETRY_EVENT_SECTIONS order', async () => {
    const files = await sectionFiles();
    expect(catalogueSubsections().map((s) => `events/${s.file}.ts`)).toEqual(
      files.map((f) => `events/${f}.ts`),
    );
  });

  it('lists each event once, in the table of the section it is declared in', async () => {
    const files = await sectionFiles();
    const subsections = catalogueSubsections();
    const problems: string[] = [];
    TELEMETRY_EVENT_SECTIONS.forEach((section, i) => {
      const file = files[i]!;
      const expected =
        subsections.find((s) => s.file === file)?.heading ?? `### <Section> (\`events/${file}.ts\`)`;
      for (const name of Object.keys(section)) {
        const listedIn = subsections.filter((s) => s.events.includes(name));
        const rows = subsections.reduce((n, s) => n + s.events.filter((e) => e === name).length, 0);
        if (listedIn.length === 1 && listedIn[0]!.file === file && rows === 1) continue;
        const where = listedIn.length
          ? `listed under ${listedIn.map((s) => `"${s.heading}"`).join(', ')}${rows > 1 ? ` (${rows} rows)` : ''}`
          : 'not listed in any section table';
        problems.push(
          `\`${name}\` is declared in events/${file}.ts but is ${where}; list it once under "${expected}"`,
        );
      }
    });
    expect(problems).toEqual([]);
  });
});
