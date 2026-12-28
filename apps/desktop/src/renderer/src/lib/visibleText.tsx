/**
 * Text an agent wrote, where the person decides something about it: characters nobody sees, or that change the order of
 * the others, are written out as their code. A direction mark or a zero-width letter could otherwise make a command read as another.
 */
import { Fragment, type ReactNode } from 'react';

/** Controls (but the line break), direction marks and other characters without a shape, and every space but the usual one. */
const HIDDEN = /((?!\n)(?:[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}))/u;
/** What an emoji is made of is no hidden character: the sign after ⚠ in ⚠️, and what joins several into one. */
const IN_EMOJI = /(?<=\p{Extended_Pictographic})\uFE0F|(?<=\p{Extended_Pictographic}\uFE0F?)\u200D(?=\p{Extended_Pictographic})/gu;

const codeOf = (char: string): string => `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;

/** Each piece of the text, with the hidden characters on their own. */
function pieces(text: string): Array<{ text: string; hidden?: true }> {
  const kept = new Set([...text.matchAll(IN_EMOJI)].map((m) => m.index));
  const out: Array<{ text: string; hidden?: true }> = [];
  let at = 0;
  let plain = '';
  for (const part of text.split(new RegExp(HIDDEN.source, 'gu'))) {
    if (HIDDEN.test(part) && !kept.has(at)) {
      if (plain) out.push({ text: plain });
      plain = '';
      out.push({ text: codeOf(part), hidden: true });
    } else plain += part;
    at += part.length;
  }
  if (plain) out.push({ text: plain });
  return out;
}

/** The same as a string, for a title or a label. */
export const visibleText = (text: string): string =>
  pieces(text)
    .map((p) => p.text)
    .join('');

const CHIP = 'rounded-[3px] bg-bad-bg px-0.5 font-mono text-[0.92em] text-bad';

/**
 * `code`: a command or an address. It is always written left to right, letter by letter, and shows where a line ends: a
 * line break can start another command. Other text keeps its own direction, and never changes that of the text around it.
 */
export function VisibleText({ text, code }: { text: string; code?: boolean }): ReactNode {
  const parts = pieces(text).map((p, i) =>
    p.hidden ? (
      <span key={i} title="A character that is not visible" className={CHIP}>
        {p.text}
      </span>
    ) : (
      <Fragment key={i}>{code ? withBreaks(p.text) : p.text}</Fragment>
    ),
  );
  return (
    <bdi dir={code ? 'ltr' : 'auto'} className={code ? '[unicode-bidi:isolate-override]' : undefined}>
      {parts}
    </bdi>
  );
}

const withBreaks = (text: string): ReactNode =>
  text.split('\n').map((line, i) => (
    <Fragment key={i}>
      {i > 0 && (
        <>
          <span title="A line break" className={CHIP}>
            ↵
          </span>
          {'\n'}
        </>
      )}
      {line}
    </Fragment>
  ));
