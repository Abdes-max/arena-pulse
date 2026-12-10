import { signal } from '@angular/core';
import { rowSelection } from './row-selection';

describe('rowSelection', () => {
  it('toggles rows and keeps only the visible ones', () => {
    const visible = signal(['a', 'b', 'c']);
    const selection = rowSelection(() => visible());

    selection.toggle('a');
    selection.toggle('c');
    expect(selection.ids()).toEqual(['a', 'c']);
    expect(selection.someSelected()).toBe(true);

    visible.set(['a', 'b']);
    expect(selection.ids()).toEqual(['a']);

    selection.toggle('a');
    expect(selection.count()).toBe(0);
  });

  it('selects every visible row, then none', () => {
    const selection = rowSelection(() => ['a', 'b']);

    selection.toggleAll();
    expect(selection.allSelected()).toBe(true);
    expect(selection.ids()).toEqual(['a', 'b']);

    selection.toggleAll();
    expect(selection.count()).toBe(0);
  });
});
