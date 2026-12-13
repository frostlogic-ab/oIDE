import { describe, expect, it } from 'vitest';
import { ATTACHMENT_LIMITS, MessageAttachments, UserMessage, type ImageAttachment } from '@oide/protocol';
import { commentTime, videoCommentsMessage } from './videoComments';

const frame = (name: string, bytes = 3): ImageAttachment => ({ kind: 'image', mediaType: 'image/jpeg', dataBase64: 'A'.repeat(Math.ceil(bytes / 3) * 4), name });

describe('videoCommentsMessage', () => {
  it('numbers the comments in order, writes m:ss, and names each frame in the order of the attachments', () => {
    const a = frame('take-2-0-06.jpg');
    const b = frame('take-2-0-48.jpg');
    const m = videoCommentsMessage(2, [
      { atSec: 6.4, body: 'The logo is clipped on the left.', frame: a },
      { atSec: 21, body: 'Why is the pricing page not shown?' },
      { atSec: 48.9, body: '  Too fast here.  ', frame: b },
      { atSec: 62.5, body: 'End card is blank.' },
    ]);
    expect(m.text).toBe(
      [
        'Comments on take 2:',
        '1. At 0:06: The logo is clipped on the left. [frame 1]',
        '2. At 0:21: Why is the pricing page not shown?',
        '3. At 0:48: Too fast here. [frame 2]',
        '4. At 1:02: End card is blank.',
      ].join('\n'),
    );
    expect(m.attachments).toEqual([a, b]);
    // It is a valid message for agents.send.
    expect(UserMessage.safeParse({ kind: 'text', text: m.text, attachments: m.attachments }).success).toBe(true);
  });

  it('adds the overall note after a blank line, and leaves an empty one out', () => {
    const c = [{ atSec: 3, body: 'Brighter.' }];
    expect(videoCommentsMessage(1, c, '  Keep it under 15 s.  ').text).toBe('Comments on take 1:\n1. At 0:03: Brighter.\n\nKeep it under 15 s.');
    expect(videoCommentsMessage(1, c, '   ').text).toBe('Comments on take 1:\n1. At 0:03: Brighter.');
  });

  it('a question-only comment produces the same shape, with no attachments', () => {
    const m = videoCommentsMessage(3, [{ atSec: 21, body: 'Why is the pricing page not shown?' }]);
    expect(m).toEqual({ text: 'Comments on take 3:\n1. At 0:21: Why is the pricing page not shown?', attachments: [] });
  });

  it('keeps a comment of several lines one list item', () => {
    expect(videoCommentsMessage(1, [{ atSec: 0, body: 'Two things:\r\n- slower\n- warmer' }]).text).toBe('Comments on take 1:\n1. At 0:00: Two things:\n   - slower\n   - warmer');
  });

  it('stays within the attachment limits: frames past the count or the total size go without their reference', () => {
    const many = Array.from({ length: ATTACHMENT_LIMITS.count + 2 }, (_, i) => ({ atSec: i, body: `c${i}`, frame: frame(`f${i}.jpg`) }));
    const m = videoCommentsMessage(1, many);
    expect(m.attachments).toHaveLength(ATTACHMENT_LIMITS.count);
    expect(MessageAttachments.safeParse(m.attachments).success).toBe(true);
    expect(m.text).toContain(`${ATTACHMENT_LIMITS.count}. At 0:0${ATTACHMENT_LIMITS.count - 1}: c${ATTACHMENT_LIMITS.count - 1} [frame ${ATTACHMENT_LIMITS.count}]`);
    expect(m.text).toContain(`${ATTACHMENT_LIMITS.count + 1}. At 0:${ATTACHMENT_LIMITS.count}: c${ATTACHMENT_LIMITS.count}\n`);

    const big = ATTACHMENT_LIMITS.imageBytes - 3;
    const heavy = Array.from({ length: 5 }, (_, i) => ({ atSec: i, body: `h${i}`, frame: frame(`h${i}.jpg`, big) }));
    const h = videoCommentsMessage(1, heavy);
    expect(h.attachments).toHaveLength(Math.floor(ATTACHMENT_LIMITS.imagesTotalBytes / big));
    expect(h.text.split('\n').at(-1)).toBe('5. At 0:04: h4');
  });

  it('commentTime is whole m:ss', () => {
    expect(commentTime(0)).toBe('0:00');
    expect(commentTime(6.97)).toBe('0:06');
    expect(commentTime(125.2)).toBe('2:05');
    expect(commentTime(-2)).toBe('0:00');
  });
});
