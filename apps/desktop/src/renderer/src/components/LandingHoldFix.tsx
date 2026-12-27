import { localLandingHoldFix, type LocalLandingHold } from '@oide/protocol';

/** What to run in a terminal to end a landing hold, each command whole and on a line of its own; nothing for a hold without one. */
export function LandingHoldFix({ reason }: { reason: LocalLandingHold | undefined }) {
  const fix = localLandingHoldFix(reason);
  if (!fix) return null;
  return (
    <span className="block mt-1 font-normal whitespace-normal" data-testid="landing-hold-fix">
      <span className="block">{fix.text}</span>
      {fix.commands.map((c) => (
        <code key={c} className="block mt-0.5 font-mono text-[11.5px] break-words select-text">
          {c}
        </code>
      ))}
    </span>
  );
}
