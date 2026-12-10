import { computed, signal } from '@angular/core';

/**
 * Checked rows of a super-admin table, kept to the rows currently shown:
 * changing a filter never leaves a hidden row selected for a bulk action.
 */
export function rowSelection(visibleIds: () => string[]) {
  const checked = signal<ReadonlySet<string>>(new Set());
  const ids = computed(() => visibleIds().filter((id) => checked().has(id)));
  const count = computed(() => ids().length);
  const allSelected = computed(() => {
    const visible = visibleIds();
    return visible.length > 0 && visible.every((id) => checked().has(id));
  });

  return {
    ids,
    count,
    allSelected,
    someSelected: computed(() => count() > 0 && !allSelected()),
    isSelected: (id: string) => checked().has(id),
    toggle(id: string): void {
      checked.update((set) => {
        const next = new Set(set);
        if (!next.delete(id)) {
          next.add(id);
        }
        return next;
      });
    },
    toggleAll(): void {
      checked.set(allSelected() ? new Set() : new Set(visibleIds()));
    },
    clear(): void {
      checked.set(new Set());
    },
  };
}

export type RowSelection = ReturnType<typeof rowSelection>;
