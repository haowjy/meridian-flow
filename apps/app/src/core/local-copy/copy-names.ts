const TREE_LIST_HEAD = "meridian:tree-list:v2:";

export const treeListCopyPrefix = (accountId: string) => `${TREE_LIST_HEAD}${accountId}:`;

/** The account a tree-list copy belongs to, or null for any other database name. */
export function treeListCopyAccount(name: string): string | null {
  if (!name.startsWith(TREE_LIST_HEAD)) return null;
  const end = name.indexOf(":", TREE_LIST_HEAD.length);
  return end < 0 ? null : name.slice(TREE_LIST_HEAD.length, end);
}
