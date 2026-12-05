/** Batch operations apply to posts still visible after filtering or refreshing the page. */
export function getBatchSelection<T extends { id: string }>(
  visiblePosts: T[],
  selectedIds: ReadonlySet<string>,
) {
  const selected = visiblePosts.filter((post) => selectedIds.has(post.id));
  return {
    selected,
    allSelected: selected.length > 0 && selected.length === visiblePosts.length,
  };
}
