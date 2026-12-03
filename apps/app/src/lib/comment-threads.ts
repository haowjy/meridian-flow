export function groupCommentThreads<T extends { id: string; parentId: string | null }>(
  comments: readonly T[],
): {
  roots: T[];
  repliesByParent: Map<string, T[]>;
} {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const repliesByParent = new Map<string, T[]>();
  const roots: T[] = [];

  for (const comment of comments) {
    if (comment.parentId && byId.has(comment.parentId)) {
      const list = repliesByParent.get(comment.parentId) ?? [];
      list.push(comment);
      repliesByParent.set(comment.parentId, list);
    } else {
      roots.push(comment);
    }
  }

  return { roots, repliesByParent };
}
