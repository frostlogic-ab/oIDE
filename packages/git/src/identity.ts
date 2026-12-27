import { GitError, toGit, type Repo } from './git.js';

/**
 * What git says when it has no name or email to commit with. Its "Please tell me who you are" advice comes first and the
 * `fatal:` line last, so a message cut at either end still matches.
 */
const NO_IDENTITY = /Please tell me who you are|(?:Author|Committer) identity unknown|empty ident|unable to auto-detect email address|no (?:name|email) was given and auto-detection is disabled|(?:name|email) consists only of disallowed characters/i;

/** Git failed because it has no name or email for a commit (an error, or git's own text). */
export function isMissingIdentity(err: unknown): boolean {
  if (typeof err === 'string') return NO_IDENTITY.test(err);
  return (err instanceof GitError && NO_IDENTITY.test(err.stderr)) || (err instanceof Error && NO_IDENTITY.test(err.message));
}

/**
 * Whether git could not make a commit in `repo` for want of an identity. Git itself is asked (`git var`), so one from
 * the environment (`GIT_AUTHOR_*`, `GIT_COMMITTER_*`) or the repository's own config counts. Any other failure is not
 * this one: false.
 */
export async function missingIdentity(repo: Repo): Promise<boolean> {
  const git = toGit(repo);
  const asks = await Promise.all(['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map((v) => git.run(['var', v]).then(() => false, isMissingIdentity)));
  return asks.includes(true);
}
