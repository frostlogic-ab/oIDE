import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { boardImagePaths, CARD_IMAGE_LIMITS, cardImageMarkdown, cardImageMime, cardImagePath, cardImageProblem, cardImageRefs, cardImageType, CardImageUpload, isCardImagePath } from './board-images.js';
import { defaultBoard, applyBoardOps, boardForAgent, goalForCard } from './board.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const pathOf = (b: Uint8Array, ext: string) => `images/${createHash('sha256').update(b).digest('hex')}.${ext}`;

describe('card images (kanban-boards.md › Images)', () => {
  it('names an image by its type and the SHA-256 of its bytes', () => {
    expect(cardImagePath(PNG)).toBe(pathOf(PNG, 'png'));
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]);
    expect(cardImagePath(jpg)).toBe(pathOf(jpg, 'jpg'));
    expect(cardImageType(new TextEncoder().encode('GIF89a...'))).toBe('gif');
    expect(cardImageType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('webp');
    // SVG (scripts), BMP and text are not card images.
    expect(cardImagePath(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined();
    expect(cardImagePath(new Uint8Array([0x42, 0x4d, 0, 0]))).toBeUndefined();
    expect(cardImageMime('images/x.jpg')).toBe('image/jpeg');
  });

  it('accepts only images/<64 hex>.<png|jpg|gif|webp> as a path', () => {
    expect(isCardImagePath(pathOf(PNG, 'png'))).toBe(true);
    for (const bad of [`images/${'A'.repeat(64)}.png`, `images/${'a'.repeat(63)}.png`, `images/${'a'.repeat(64)}.svg`, `../images/${'a'.repeat(64)}.png`, `x/images/${'a'.repeat(64)}.png`, 'board.json'])
      expect(isCardImagePath(bad)).toBe(false);
    expect(CardImageUpload.safeParse({ path: pathOf(PNG, 'png'), data: Buffer.from(PNG).toString('base64') }).success).toBe(true);
    expect(CardImageUpload.safeParse({ path: pathOf(PNG, 'png'), data: 'not base64!' }).success).toBe(false);
  });

  it('says why bytes cannot be an image path: another type, another content, too large', () => {
    expect(cardImageProblem(pathOf(PNG, 'png'), PNG)).toBeNull();
    expect(cardImageProblem(pathOf(PNG, 'jpg'), PNG)).toMatch(/does not hold/);
    expect(cardImageProblem(pathOf(PNG, 'png'), new Uint8Array([...PNG, 4]))).toMatch(/does not hold/);
    const big = new Uint8Array(CARD_IMAGE_LIMITS.bytes + 1);
    big.set(PNG);
    expect(cardImageProblem(pathOf(big, 'png'), big)).toMatch(/larger than/);
  });

  it('finds the images a description shows, once each, outside code fences', () => {
    const a = pathOf(PNG, 'png');
    const b = `images/${'b'.repeat(64)}.webp`;
    const c = `images/${'c'.repeat(64)}.gif`;
    const md = [`Look: ${cardImageMarkdown(a, 'Login [form]')}`, `![second](${b} "title") and again ![x](${a})`, '```md', `![example](${c})`, '```', '![remote](https://example.com/x.png)', `![rel](./${c})`].join('\n');
    expect(cardImageRefs(md)).toEqual([
      { path: a, alt: 'Login  form' },
      { path: b, alt: 'second' },
    ]);
    expect(cardImageMarkdown(a, '')).toBe(`![Screenshot](${a})`);
  });

  it('board_read lists a card\'s images and the goal tells the agent to look at them', () => {
    const a = pathOf(PNG, 'png');
    const { board, results } = applyBoardOps(defaultBoard(), [{ op: 'add_card', title: 'Fix the header', body: `The header overlaps:\n\n${cardImageMarkdown(a)}` }], { author: 'user' });
    const cardId = results[0]!.cardId!;
    expect(boardImagePaths(board)).toEqual(new Set([a]));
    expect(boardForAgent(board, { cardId })).toMatchObject({ images: [{ path: a, alt: 'Screenshot' }] });
    const card = board.cards.find((c) => c.id === cardId)!;
    expect(goalForCard(board, card, { boardId: 'b1', boardTitle: 'B' })).toContain('The description shows an image (images/…): board_read returns it');
    const plain = applyBoardOps(defaultBoard(), [{ op: 'add_card', title: 'No image' }], { author: 'user' }).board;
    expect(goalForCard(plain, plain.cards[0]!, { boardId: 'b1', boardTitle: 'B' })).not.toContain('board_read returns');
    expect(boardForAgent(plain, { cardId: plain.cards[0]!.id })).not.toHaveProperty('images');
  });
});
