import { z } from 'zod';

/** What main and the PDF reader process (pdf-worker.ts, ADR 0072) say to each other. Each side parses what it gets. */

const count = z.number().int().nonnegative();

export const pdfRequestSchema = z.object({
  /** The process ends itself when oIDE is gone. */
  mainPid: z.number().int().positive(),
  bytes: z.custom<Uint8Array>((v) => v instanceof Uint8Array),
  /** Pages read from the start, and characters of text after which it stops. */
  maxPages: count,
  maxText: count,
  /** Bytes of memory (RSS) at which the process ends itself. */
  memory: count,
});
export type PdfRequest = z.infer<typeof pdfRequestSchema>;

const pdfPageSchema = z.object({
  /** Counted from 1, as a PDF viewer does. */
  number: z.number().int().positive(),
  /** What is printed on the page when the file says so and it differs (`iv`). */
  label: z.string().max(20).optional(),
  text: z.string(),
  /** Start and end of each piece of `text` that oIDE added, one after the other: `find` looks past them. */
  marks: z.array(count),
});
export type PdfPage = z.infer<typeof pdfPageSchema>;

export const pdfReplySchema = z.discriminatedUnion('type', [
  /** The parser is loaded, and files and network are closed. */
  z.object({ type: z.literal('ready') }),
  z.object({
    type: z.literal('text'),
    title: z.string().max(1000),
    /** When the file was last changed, `2026-12-31`, as it says itself. */
    modified: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    pageCount: z.number().int().positive(),
    pages: z.array(pdfPageSchema).max(10_000),
    /** Pages the parser failed on. */
    broken: z.array(count).max(10_000),
    /** The file does not end as a PDF does: it may be cut off. */
    unfinished: z.boolean(),
  }),
  z.object({ type: z.literal('failed'), why: z.enum(['encrypted', 'damaged']) }),
]);
export type PdfReply = z.infer<typeof pdfReplySchema>;
export type PdfText = Omit<Extract<PdfReply, { type: 'text' }>, 'type'>;
