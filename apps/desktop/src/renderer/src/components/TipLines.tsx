/**
 * Content for the kit's `Tooltip` on a badge or chip (lib/badgeTips.ts): one line each, wrapped at
 * 300px. The first line carries the badge's specifics, the rest the fixed sentence.
 */
export function TipLines({ lines, lead }: { lines: readonly string[]; /** Shown first, kept out of the accessible description (the trigger already reads it). */ lead?: string }) {
  return (
    <span className="block w-max max-w-[300px] whitespace-normal text-left">
      {lead && (
        <span aria-hidden="true" className="block">
          {lead}
        </span>
      )}
      {lines.map((line, i) => (
        <span key={i} className={i === 0 && !lead ? 'block' : 'block mt-1 font-normal'}>
          {/* A space between lines, so the accessible description reads as sentences. */}
          {(i > 0 || lead) && ' '}
          {line}
        </span>
      ))}
    </span>
  );
}

/**
 * A badge or chip that only explains itself: a tab stop so the tooltip opens on keyboard focus too
 * (the tooltip is its accessible description), with the focus ring of the design system.
 */
export const TIP_TRIGGER = 'outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-ground';
