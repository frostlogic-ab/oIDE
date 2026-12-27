// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Select, TextArea, TextField, fieldClass } from './Fields.js';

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

describe('fields by touch', () => {
  afterEach(cleanup);

  it('every field is 44px high for a finger, at each size', () => {
    const { getByLabelText } = render(
      createElement(
        'div',
        null,
        createElement(TextField, { label: 'Name', size: 28 }),
        createElement(TextArea, { label: 'Goal', rows: 1 }),
        createElement(Select, { label: 'Project', options: [] }),
      ),
    );
    for (const label of ['Name', 'Goal', 'Project']) expect(getByLabelText(label).className.split(' ')).toContain('touch:min-h-11');
    for (const size of [28, 34, 36] as const) expect(fieldClass(size)).toContain('touch:min-h-11');
  });
});
