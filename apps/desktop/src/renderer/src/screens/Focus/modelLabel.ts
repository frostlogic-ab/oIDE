import { providerOf, type AgentSummary } from '@oide/protocol';
import { modelFamily } from '@oide/ui';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';

/** The model an agent runs on, by name: Claude's family ("Opus"), another CLI's own label for it, or "default model". */
export function useModelLabel(agent: Pick<AgentSummary, 'model' | 'provider'>): string {
  const agyModels = useAgy((s) => s.info?.models);
  const codexModels = useCodex((s) => s.info?.models);
  const provider = providerOf(agent);
  if (agent.model === 'default') return 'default model';
  if (provider === 'claude') return modelFamily(agent.model);
  return (provider === 'codex' ? codexModels : agyModels)?.find((m) => m.id === agent.model)?.label ?? agent.model;
}
