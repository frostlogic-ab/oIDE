import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { associationKind, FILE_ASSOCIATIONS, openDialogFilters } from './file-associations';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

/** The `fileAssociations` flow entries of electron-builder.yml (mac; linux reuses them by anchor). */
function builderEntries(): Array<{ ext: string[]; name: string; mimeType: string; rank: string; role: string }> {
  const yml = read('../../electron-builder.yml');
  const block = yml.slice(yml.indexOf('fileAssociations: &fileAssociations'));
  const out = [];
  for (const line of block.split('\n').slice(1)) {
    const m = /^\s+- \{ ext: \[([^\]]+)\], name: ([^,]+), description: [^,]+, mimeType: ([^,]+), role: (\w+), rank: (\w+) \}\s*$/.exec(line);
    if (!m) break;
    out.push({ ext: m[1]!.split(',').map((e) => e.trim()), name: m[2]!.trim(), mimeType: m[3]!.trim(), role: m[4]!, rank: m[5]! });
  }
  return out;
}

describe('file associations', () => {
  it('electron-builder.yml (macOS, Linux) registers exactly these types, as an alternate editor', () => {
    const yml = read('../../electron-builder.yml');
    expect(builderEntries()).toEqual(FILE_ASSOCIATIONS.map((a) => ({ ext: [...a.extensions], name: a.name, mimeType: a.mimeType, role: 'Editor', rank: 'Alternate' })));
    expect(yml).toMatch(/\nlinux:[\s\S]*fileAssociations: \*fileAssociations/);
    // Windows: the installer script, never electron-builder's own (it would always take over the defaults).
    expect(yml).toMatch(/\nnsis:[\s\S]*include: build\/installer\.nsh/);
    expect(yml.slice(yml.indexOf('\nwin:'), yml.indexOf('\nnsis:'))).not.toMatch(/fileAssociations/);
  });

  it('the Windows installer registers exactly these extensions and ProgIDs', () => {
    const nsh = read('../../build/installer.nsh');
    const forEach = nsh.slice(nsh.indexOf('!macro oideForEachType'), nsh.indexOf('!macroend', nsh.indexOf('!macro oideForEachType')));
    const pairs = [...forEach.matchAll(/!insertmacro \$\{MACRO\} "([^"]+)" "([^"]+)"/g)].map((m) => [m[1], m[2]]);
    expect(pairs).toEqual(FILE_ASSOCIATIONS.flatMap((a) => a.extensions.map((e) => [e, a.id])));
    const progIds = nsh.slice(nsh.indexOf('!macro oideForEachProgId'), nsh.indexOf('!macroend', nsh.indexOf('!macro oideForEachProgId')));
    expect([...progIds.matchAll(/!insertmacro \$\{MACRO\} "([^"]+)" "([^"]+)"/g)].map((m) => [m[1], m[2]])).toEqual(FILE_ASSOCIATIONS.map((a) => [a.id, a.name]));
  });

  it('the default stays off unless the user ticks the box (or a silent install passes --default-editor)', () => {
    const nsh = read('../../build/installer.nsh');
    const init = nsh.slice(nsh.indexOf('!macro customInit'), nsh.indexOf('!macroend', nsh.indexOf('!macro customInit')));
    expect(init).toMatch(/StrCpy \$oideDefaultEditor "0"/);
    expect(init).toMatch(/"--default-editor"/);
    // GetOptions matches a prefix: only the bare switch counts.
    expect(init).toMatch(/\$\{If\} \$R1 == ""\s+\$\{OrIf\} \$R0 == "\/"/);
    // An update keeps the choice: the uninstall step of an update leaves every association alone.
    const un = nsh.slice(nsh.indexOf('!macro customUnInstall'));
    expect(un).toMatch(/\$\{IfNot\} \$\{isUpdated\}/);
  });

  it('names the kind of a file for telemetry', () => {
    expect(associationKind('a.TSX')).toBe('typescript');
    expect(associationKind('README.markdown')).toBe('markdown');
    expect(associationKind('index.htm')).toBe('html');
    expect(associationKind('Makefile')).toBe('other');
    expect(associationKind('photo.png')).toBe('other');
  });

  it('Open file… offers the associated types first and every file last', () => {
    const f = openDialogFilters();
    expect(f[0]!.extensions).toEqual(expect.arrayContaining(['js', 'ts', 'html', 'css', 'md']));
    expect(f.at(-1)).toEqual({ name: 'All files', extensions: ['*'] });
  });
});
