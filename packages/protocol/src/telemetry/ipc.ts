import { z } from 'zod';
import { TelemetryScreen } from './screens.js';

const Vital = z.number().nonnegative().max(60_000);

/** What the renderer may report (`telemetry.track`). Main validates again and decides; it may drop anything. */
export const TelemetryTrackInput = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pageview'), screen: TelemetryScreen, section: z.string().max(40).optional() }),
  z.object({
    type: z.literal('event'),
    name: z.string().min(1).max(50),
    props: z.record(z.string().max(50), z.union([z.string().max(200), z.number(), z.boolean()])).default({}),
  }),
  z.object({
    type: z.literal('error'),
    source: z.enum(['window', 'unhandledrejection', 'boundary']),
    name: z.string().max(120),
    message: z.string().max(2000),
    stack: z.string().max(8000).optional(),
  }),
  /** Web vitals of one screen visit, as Umami's tracker measures them (`performance` payloads). */
  z.object({
    type: z.literal('vitals'),
    screen: TelemetryScreen,
    section: z.string().max(40).optional(),
    fcp: Vital.optional(),
    lcp: Vital.optional(),
    cls: z.number().nonnegative().max(100).optional(),
    inp: Vital.optional(),
    ttfb: Vital.optional(),
  }),
]);
export type TelemetryTrackInput = z.infer<typeof TelemetryTrackInput>;

/** Why telemetry cannot be turned on in this run. */
export const TelemetryUnavailableReason = z.enum(['compiled-out', 'do-not-track', 'env', 'test']);
export type TelemetryUnavailableReason = z.infer<typeof TelemetryUnavailableReason>;

export const TelemetryStatus = z.object({
  /** False when this build or run can never send (no endpoint compiled in, DO_NOT_TRACK, OIDE_TELEMETRY=0, tests). */
  available: z.boolean(),
  reason: TelemetryUnavailableReason.optional(),
  usageAnalytics: z.boolean(),
  errorReports: z.boolean(),
  /** Show the first-run question now (not answered yet, asked fewer than `MAX_CONSENT_PROMPTS` times). */
  showPrompt: z.boolean(),
});
export type TelemetryStatus = z.infer<typeof TelemetryStatus>;

/** `shown`: the question is on screen (counted once per launch); `later`: closed without choosing. */
export const TelemetryConsentInput = z.object({ choice: z.enum(['shown', 'accept', 'decline', 'later']) });
export type TelemetryConsentInput = z.infer<typeof TelemetryConsentInput>;

/** The first-run question is shown on at most this many launches when closed without a choice, then never again. */
export const MAX_CONSENT_PROMPTS = 2;
