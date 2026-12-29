import { AGY_DEFAULT_MODEL, CODEX_DEFAULT_MODEL, type AgentProvider } from '@oide/protocol';

/** Claude Code aliases, fastest first (the service passes the alias to the CLI). */
export const CLAUDE_MODELS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'haiku', label: 'Haiku: answers fastest' },
  { value: 'sonnet', label: 'Sonnet: fast and capable' },
  { value: 'opus', label: 'Opus: slower, most capable' },
  { value: 'fable', label: 'Fable' },
];

/** The model a CLI starts on when the person picks it: Sonnet, or the other CLI's own default. */
export function defaultOrchestratorModel(provider: AgentProvider): string {
  return provider === 'codex' ? CODEX_DEFAULT_MODEL : provider === 'antigravity' ? AGY_DEFAULT_MODEL : 'sonnet';
}
