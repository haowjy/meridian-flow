import type { DocxComment } from "./types.js";

export interface DocxCommentThread {
  root: DocxComment;
  replies: DocxComment[];
}

export function threadDocxComments(
  comments: readonly DocxComment[],
  fallbackDate: string,
): DocxCommentThread[] {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  // Some producers chain a reply to the reply before it; follow the chain to the thread root.
  const rootOf = (comment: DocxComment): DocxComment => {
    const seen = new Set<string>([comment.id]);
    let current = comment;
    while (current.parentId && !seen.has(current.parentId)) {
      const parent = byId.get(current.parentId);
      if (!parent) break;
      seen.add(parent.id);
      current = parent;
    }
    return current;
  };
  const grouped = new Map<
    string,
    { root: DocxComment; replies: { comment: DocxComment; order: number }[] }
  >();
  for (const [order, comment] of comments.entries()) {
    const root = rootOf(comment);
    let thread = grouped.get(root.id);
    if (!thread) {
      thread = { root, replies: [] };
      grouped.set(root.id, thread);
    }
    if (comment.id !== root.id) thread.replies.push({ comment, order });
  }
  return [...grouped.values()].map(({ root, replies }) => {
    replies.sort((a, b) => {
      const aDate = a.comment.date ?? fallbackDate;
      const bDate = b.comment.date ?? fallbackDate;
      return aDate < bDate ? -1 : aDate > bDate ? 1 : a.order - b.order;
    });
    return { root, replies: replies.map((item) => item.comment) };
  });
}
