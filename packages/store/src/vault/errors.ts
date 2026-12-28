export type VaultErrorCode =
  /** There is no Vault in this database yet. */
  | 'none'
  /** There is one already. */
  | 'exists'
  | 'locked'
  /** Only a locked Vault is removed. */
  | 'unlocked'
  | 'wrong_passphrase'
  | 'wrong_code'
  /** A new passphrase is only set after opening with the recovery code. */
  | 'needs_code'
  /** A blob that was changed, cut off, moved to another row or written with another key. */
  | 'damaged'
  | 'not_found'
  | 'invalid';

/**
 * Every error of the Vault. The message never holds content: no name, note, host, value, passphrase or code, and no
 * `cause`, since a parse error may quote the text it failed on.
 */
export class VaultError extends Error {
  constructor(
    readonly code: VaultErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'VaultError';
  }
}
