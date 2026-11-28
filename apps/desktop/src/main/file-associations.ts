/**
 * The file types oIDE registers for with the operating system (docs/wiki/pages/file-associations.md).
 *
 * Windows: the installer always lists oIDE under "Open with" for these extensions, and makes it the
 * default app only when the user ticks the box on the installer page (apps/desktop/build/installer.nsh).
 * macOS and Linux: oIDE is registered as an alternate editor (`fileAssociations` in
 * electron-builder.yml); the user makes it the default in Finder (Get Info › Open with › Change All)
 * or with their desktop's default-apps settings. `file-associations.test.ts` keeps all three in sync
 * with this list.
 */
export interface FileAssociation {
  /** Telemetry kind and the ProgID suffix (`oIDE.<id>`) on Windows. */
  id: 'javascript' | 'typescript' | 'html' | 'css' | 'markdown';
  /** Shown in the file manager ("TypeScript file") and the Open file… filter. */
  name: string;
  /** Without the dot, lower case. */
  extensions: readonly string[];
  /** Linux desktop entry MimeType. */
  mimeType: string;
}

export const FILE_ASSOCIATIONS: readonly FileAssociation[] = [
  { id: 'javascript', name: 'JavaScript', extensions: ['js', 'mjs', 'cjs', 'jsx'], mimeType: 'text/javascript' },
  { id: 'typescript', name: 'TypeScript', extensions: ['ts', 'mts', 'cts', 'tsx'], mimeType: 'application/x-typescript' },
  { id: 'html', name: 'HTML', extensions: ['html', 'htm'], mimeType: 'text/html' },
  { id: 'css', name: 'CSS', extensions: ['css'], mimeType: 'text/css' },
  { id: 'markdown', name: 'Markdown', extensions: ['md', 'markdown'], mimeType: 'text/markdown' },
];

/** Which associated type a file name is, or `other`. */
export function associationKind(fileName: string): FileAssociation['id'] | 'other' {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return 'other';
  const ext = fileName.slice(dot + 1).toLowerCase();
  return FILE_ASSOCIATIONS.find((a) => a.extensions.includes(ext))?.id ?? 'other';
}

/** Filters for Files › Open file…: the associated types first, then everything. */
export function openDialogFilters(): Array<{ name: string; extensions: string[] }> {
  return [
    { name: 'Code and Markdown', extensions: FILE_ASSOCIATIONS.flatMap((a) => a.extensions) },
    ...FILE_ASSOCIATIONS.map((a) => ({ name: a.name, extensions: [...a.extensions] })),
    { name: 'All files', extensions: ['*'] },
  ];
}
