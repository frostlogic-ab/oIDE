// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TextArea } from './Fields.js';

describe('TextArea', () => {
  afterEach(cleanup);

  it('is not resizable by default', () => {
    const { getByLabelText } = render(createElement(TextArea, { label: 'Message' }));
    const box = getByLabelText('Message');
    expect(box.className).toContain('resize-none');
    expect(box.className).not.toContain('resize-y');
  });

  it('can be made taller by the user when resizable, never shorter than its rows', () => {
    const { getByLabelText } = render(createElement(TextArea, { label: 'Goal', resizable: true, rows: 4 }));
    const box = getByLabelText('Goal');
    expect(box.className).toContain('resize-y');
    expect(box.className).not.toContain('resize-none');
    expect(box.getAttribute('style')).toContain('min-height: calc(4lh + 22px)');
  });
});
