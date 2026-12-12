import { z } from 'zod';
import { CountBucket } from '../buckets.js';
import { def } from '../define.js';

/** The design canvas and design review. */
export const DESIGN_EVENTS = {
  review_design_compare_opened: def({
    from: 'renderer',
    question:
      "When a builder's card links a design, do people compare its screenshots with the design in Review (Compare with design, ADR 0041 amendment), and do they look side by side or as an overlay? Never the design, the screenshot or the card.",
    props: z.object({ mode: z.enum(['side_by_side', 'overlay']) }),
  }),
  design_canvas_opened: def({
    from: 'renderer',
    question: "Do people lay a design's pages and sizes side by side on the Canvas, and how many frames do they keep there?",
    props: z.object({ frames: CountBucket }),
  }),
  design_canvas_frame: def({
    from: 'renderer',
    question:
      "Do people reshape the Canvas's frames (change a frame's size from its menu or by dragging its right edge, show a page at full height, duplicate a frame), take back a removed frame with Undo, and start an emptied canvas over? Never the pages, sizes or the design.",
    props: z.object({ action: z.enum(['size', 'drag_width', 'full_height', 'duplicate', 'remove', 'undo_remove', 'reset_layout', 'undo_reset']) }),
  }),
  design_select_used: def({
    from: 'renderer',
    question:
      "Do people inspect designs with the Preview's Select tool and Design panel: select an element, measure between two (Alt), or copy the selection's CSS or Tailwind classes?",
    props: z.object({ action: z.enum(['select', 'measure', 'copy_css', 'copy_tailwind']) }),
  }),
  design_styles_action: def({
    from: 'renderer',
    question:
      "Do people use a design's Styles tab (Design panel) to change a variable once for every page, or to turn a colour written out across the files into a variable?",
    props: z.object({ action: z.enum(['edit_var', 'make_var']) }),
  }),
  design_edit: def({
    from: 'renderer',
    question:
      "Do people edit designs by hand in the Design panel (text, fill, type, spacing, size, radius, auto layout, a React design's Tailwind class chips), which sections do they use, and do the edits get saved, discarded (and brought back with Undo discard), taken back one by one from the pending list, refused by Save, or sent to the agent as a request (an element the source map can't edit), at once or queued in Feedback? Never the values, the elements or the design.",
    props: z.object({
      section: z.enum(['text', 'fill', 'stroke', 'radius', 'size', 'spacing', 'layout', 'effects', 'opacity', 'classes', 'layers', 'insert']),
      outcome: z.enum(['saved', 'discarded', 'via_agent', 'queued', 'restored', 'reverted', 'refused']),
      count: CountBucket,
    }),
  }),
  design_field_action: def({
    from: 'renderer',
    question:
      "Do the Design panel's fields work for people: do they reset one changed field to the page's value, how often is a typed value refused, do they jump from the selection to its source with Show in Code, edit text from the keyboard (Edit text, F2), and pick the design's colour variables? Never the values, properties, variables, elements or the design.",
    props: z.object({ action: z.enum(['reset', 'refused', 'show_in_code', 'edit_text', 'use_variable']) }),
  }),
  design_layers_action: def({
    from: 'renderer',
    question:
      "Do people restructure designs from the Layers panel (duplicate, delete, group, ungroup, reorder, drag, rename), hide elements in the preview (and show them all again), filter the list and select ranges of rows, and which actions do they use? Never the elements, their names, the filter text or the design.",
    props: z.object({ action: z.enum(['duplicate', 'delete', 'group', 'ungroup', 'move_up', 'move_down', 'drag', 'rename', 'hide', 'show_all', 'filter', 'range_select']) }),
  }),
  design_insert: def({
    from: 'renderer',
    question:
      "Do people add things to a design by hand (the Insert tools: a frame, text, an image, a button, a field, a divider; a reusable block from Assets), and where (at the selection, where they drop or click, at the end of the page); and do they replace images and make, rename or unmark blocks? Never the content, file names, block names or the design.",
    props: z.object({
      what: z.enum(['frame', 'text', 'image', 'button', 'input', 'divider', 'block', 'replace_image', 'make_block', 'rename_block', 'unblock']),
      place: z.enum(['selection', 'drop', 'click', 'end']).optional(),
    }),
  }),
  design_canvas_action: def({
    from: 'renderer',
    question:
      "Do people move and resize design elements directly on the canvas (resize handles, padding and gap handles, drag to reorder, moving positioned elements and arrow-key nudges) and align or distribute a multiple selection, and which gestures do they use? Never the elements, values or the design.",
    props: z.object({ action: z.enum(['resize', 'padding', 'gap', 'reorder', 'move', 'align', 'distribute']) }),
  }),
} as const;
