import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Git, GitError, isMissingIdentity, missingIdentity } from '../src/index.js';
import { cleanup, makeRepo, sh, tempDir } from './helpers.js';

describe('missingIdentity', () => {
  let repo: string;
  let config: string;
  beforeEach(() => {
    repo = makeRepo();
    for (const k of ['user.name', 'user.email']) {
      try {
        sh(repo, 'config', '--unset', k);
      } catch {
        // Not set in the repository.
      }
    }
    config = join(tempDir(), 'gitconfig');
    // Never one git makes up from this computer's user and host name.
    writeFileSync(config, '[user]\n\tuseConfigOnly = true\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL', config);
    for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) vi.stubEnv(k, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    cleanup();
  });

  it('is true with none, and git’s own refusal to commit is recognised', async () => {
    expect(await missingIdentity(repo)).toBe(true);
    const err = await new Git({ cwd: repo }).run(['commit', '--allow-empty', '-m', 'x']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect(isMissingIdentity(err)).toBe(true);
    // The message alone too: it only keeps git's last lines.
    expect(isMissingIdentity((err as Error).message)).toBe(true);
  });

  it('counts one from the global config, the repository’s config or the environment', async () => {
    sh(repo, 'config', 'user.name', 'R');
    expect(await missingIdentity(repo)).toBe(true);
    sh(repo, 'config', 'user.email', 'r@example.com');
    expect(await missingIdentity(repo)).toBe(false);
    sh(repo, 'config', '--unset', 'user.name');
    sh(repo, 'config', '--unset', 'user.email');
    vi.stubEnv('GIT_AUTHOR_NAME', 'A');
    vi.stubEnv('GIT_AUTHOR_EMAIL', 'a@example.com');
    // A merge commit needs both.
    expect(await missingIdentity(repo)).toBe(true);
    vi.stubEnv('GIT_COMMITTER_NAME', 'C');
    vi.stubEnv('GIT_COMMITTER_EMAIL', 'c@example.com');
    expect(await missingIdentity(repo)).toBe(false);
  });

  it('any other failure is not a missing identity', async () => {
    expect(await missingIdentity(join(repo, 'nowhere'))).toBe(false);
    expect(isMissingIdentity(new Error("Unable to create '/r/.git/index.lock': File exists."))).toBe(false);
    expect(isMissingIdentity(undefined)).toBe(false);
  });
});
