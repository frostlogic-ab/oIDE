import { z } from 'zod';
import { AgentProvider } from '../../agent.js';
import { USAGE_RANGES } from '../../usage.js';
import { def } from '../define.js';

/** The Usage screen (status bar › Tokens today). Its numbers stay local: no event carries a token count, a rate or a percentage. */
export const USAGE_EVENTS = {
  usage_subscription_chart: def({
    from: 'renderer',
    question:
      'Do people use Usage › Per subscription to compare tokens with quota burn, for which kind of subscription (Claude Code, Codex, Antigravity), on which plan window, over which range? Sent when the person picks a subscription or a window; never the subscription, its label or id, nor any number from the chart.',
    props: z.object({
      provider: AgentProvider,
      /** The plan window burn is measured on: Codex's 300 and 10080 minutes count as five_hour and seven_day; none without readings. */
      window: z.enum(['five_hour', 'seven_day', 'other', 'none']),
      range: z.enum(USAGE_RANGES),
    }),
  }),
} as const;
