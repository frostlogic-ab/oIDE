import { describe, expect, it } from 'vitest';
import { ATTACHMENT_LIMITS, MessageAttachments, UserMessage, type ImageAttachment } from '@oide/protocol';
import { commentTime, sceneIndexAt, sceneRange, sceneStep, videoCommentsMessage } from './videoComments';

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

const SCENES = [
  { id: 'hook', title: 'Ship faster', startSec: 0, endSec: 4 },
  { id: 'sign-in', title: 'Sign in in one tap', startSec: 4, endSec: 9 },
  { id: 'closing', title: 'oIDE', startSec: 10, endSec: 14.5 },
];

describe('scene comments', () => {
  it('a comment with a scene names its id, title and range; a plain time comment is unchanged', () => {
    const f = frame('take-2-0-06.jpg');
    const m = videoCommentsMessage(
      2,
      [
        { atSec: 6.4, body: 'The button is hard to read.', frame: f, sceneId: 'sign-in' },
        { atSec: 9.5, body: 'Why the pause here?' },
        { atSec: 10, body: 'Bigger logo.', sceneId: 'closing' },
      ],
      undefined,
      SCENES,
    );
    expect(m.text).toBe(
      [
        'Comments on take 2:',
        '1. At 0:06 · Scene sign-in "Sign in in one tap" (0:04–0:09): The button is hard to read. [frame 1]',
        '2. At 0:09: Why the pause here?',
        '3. At 0:10 · Scene closing "oIDE" (0:10–0:14.5): Bigger logo.',
      ].join('\n'),
    );
    expect(m.attachments).toEqual([f]);
    // The same time comment reads the same with or without the take's scenes.
    expect(videoCommentsMessage(2, [{ atSec: 21, body: 'Why is the pricing page not shown?' }], undefined, SCENES).text).toBe('Comments on take 2:\n1. At 0:21: Why is the pricing page not shown?');
    // A scene the take does not list (yet) is still named by its id.
    expect(videoCommentsMessage(2, [{ atSec: 1, body: 'x', sceneId: 'gone' }]).text).toBe('Comments on take 2:\n1. At 0:01 · Scene gone: x');
  });

  it('sceneIndexAt: the scene holding a moment ([start, end), the last one its end too), -1 between or outside', () => {
    expect([0, 3.9, 4, 8.99, 9, 9.5, 10, 14.5, 15].map((t) => sceneIndexAt(SCENES, t))).toEqual([0, 0, 1, 1, -1, -1, 2, 2, -1]);
    expect(sceneIndexAt(undefined, 1)).toBe(-1);
    expect(sceneIndexAt(SCENES, Number.NaN)).toBe(-1);
  });

  it('sceneStep: the scene before or after, from inside a scene or between two', () => {
    expect(sceneStep(SCENES, 5, 1)).toBe(2);
    expect(sceneStep(SCENES, 5, -1)).toBe(0);
    expect(sceneStep(SCENES, 0, -1)).toBe(-1);
    expect(sceneStep(SCENES, 12, 1)).toBe(-1);
    expect(sceneStep(SCENES, 9.5, 1)).toBe(2);
    expect(sceneStep(SCENES, 9.5, -1)).toBe(1);
    expect(sceneStep(SCENES, 20, -1)).toBe(2);
    expect(sceneStep(undefined, 0, 1)).toBe(-1);
  });

  it('sceneRange writes m:ss–m:ss, with tenths when not whole', () => {
    expect(sceneRange(SCENES[1]!)).toBe('0:04–0:09');
    expect(sceneRange(SCENES[2]!)).toBe('0:10–0:14.5');
  });
});
