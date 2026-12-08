import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { isSafeProjectFilePath } from '@oide/protocol';

/** A design-rules file that is not a file inside its project (artifacts.md › Design rules). */
export class DesignRulesPathError extends Error {}

/**
 * Absolute path of a design-rules file named relative to the project root. Refused when the name is not
 * a safe relative path (`isSafeProjectFilePath`: no `..`, no drive, no `.git`), when it leaves the
 * project lexically, when it is not an existing regular file, or when its real path (after links) is
 * outside the project's real folder: a cloned repo cannot point a design at `~/.ssh` through a link.
 */
export async function resolveProjectFile(projectPath: string, rel: string): Promise<string> {
  if (!isSafeProjectFilePath(rel)) throw new DesignRulesPathError(`"${rel}" is not a file path inside the project.`);
  const base = resolve(projectPath);
  const file = resolve(base, ...rel.split('/'));
  const outside = (from: string, to: string) => {
    const r = relative(from, to);
    return !r || r.startsWith('..') || isAbsolute(r);
  };
  if (outside(base, file)) throw new DesignRulesPathError(`"${rel}" is outside the project.`);
  const [realBase, real] = await Promise.all([realpath(base).catch(() => undefined), realpath(file).catch(() => undefined)]);
  if (!realBase) throw new DesignRulesPathError('The project folder is gone.');
  if (!real) throw new DesignRulesPathError(`"${rel}" is not a file in the project.`);
  if (outside(realBase, real)) throw new DesignRulesPathError(`"${rel}" leads outside the project.`);
  if (!(await stat(real)).isFile()) throw new DesignRulesPathError(`"${rel}" is not a file.`);
  return file;
}
