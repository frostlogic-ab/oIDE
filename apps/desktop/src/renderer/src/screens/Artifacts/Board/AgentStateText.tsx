import { Tooltip, cn } from '@oide/ui';
import { TIP_TRIGGER, TipLines } from '../../../components/TipLines';
import type { CardAgentState } from './agentState';

/** A linked agent's state in words, on the card's tile and in the card panel; a tab stop only when it has a tooltip. */
export function AgentStateText({ state, className }: { state: CardAgentState; className?: string }) {
  if (state.tip.length === 0) {
    return (
      <span className={cn('shrink-0', className)} style={{ color: state.color }}>
        {state.label}
      </span>
    );
  }
  return (
    <Tooltip content={<TipLines lines={state.tip} />} placement="bottom-start" portal anchorClassName="shrink-0">
      <span tabIndex={0} className={cn(TIP_TRIGGER, 'rounded-[4px]', className)} style={{ color: state.color }}>
        {state.label}
      </span>
    </Tooltip>
  );
}
