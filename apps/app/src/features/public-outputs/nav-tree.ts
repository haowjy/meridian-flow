import type { SnapshotNavNode } from "@meridian/contracts/outputs";

export type FlatNavDocument = {
  itemKey: string;
  title: string;
  segment: string;
};

export function flattenNavDocuments(nodes: readonly SnapshotNavNode[]): FlatNavDocument[] {
  const result: FlatNavDocument[] = [];
  function walk(list: readonly SnapshotNavNode[]) {
    for (const node of list) {
      if ("children" in node) {
        walk(node.children);
      } else if (node.kind === "document") {
        result.push({
          itemKey: node.itemKey,
          title: node.title,
          segment: node.segment,
        });
      }
    }
  }
  walk(nodes);
  return result;
}

export function firstDocumentKey(nodes: readonly SnapshotNavNode[]): string | null {
  for (const node of nodes) {
    if ("children" in node) {
      const nested = firstDocumentKey(node.children);
      if (nested) return nested;
    } else if (node.kind === "document") {
      return node.itemKey;
    }
  }
  return null;
}

export function findNavNodeByItemKey(
  nodes: readonly SnapshotNavNode[],
  itemKey: string,
): Extract<SnapshotNavNode, { itemKey: string }> | null {
  for (const node of nodes) {
    if ("children" in node) {
      const nested = findNavNodeByItemKey(node.children, itemKey);
      if (nested) return nested;
    } else if (node.itemKey === itemKey) {
      return node;
    }
  }
  return null;
}

export type ResolvedSnapshotHref =
  | { kind: "item"; itemKey: string; hash: string }
  | { kind: "asset"; url: string }
  | { kind: "hash"; hash: string }
  | { kind: "external"; url: string }
  | { kind: "blocked" };

const SENTINEL_ORIGIN = "https://meridian.invalid";

export function resolveSnapshotHref(
  rawHref: string,
  slugOrToken: string,
  currentItemKey: string,
): ResolvedSnapshotHref {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed === "#") return { kind: "blocked" };
  if (trimmed.startsWith("#")) return { kind: "hash", hash: trimmed };

  const encodedCred = encodeURIComponent(slugOrToken);
  const basePath = `/api/public/outputs/${encodedCred}/items/${encodeURIComponent(currentItemKey)}`;
  let parsed: URL;
  try {
    parsed = new URL(trimmed, `${SENTINEL_ORIGIN}${basePath}`);
  } catch {
    return { kind: "blocked" };
  }

  if (parsed.origin === SENTINEL_ORIGIN) {
    const itemsPrefix = `/api/public/outputs/${encodedCred}/items/`;
    const assetsPrefix = `/api/public/outputs/${encodedCred}/assets/`;
    if (parsed.pathname.startsWith(itemsPrefix)) {
      const rawKey = parsed.pathname.slice(itemsPrefix.length);
      if (!rawKey) return { kind: "blocked" };
      return {
        kind: "item",
        itemKey: decodeURIComponent(rawKey),
        hash: parsed.hash,
      };
    }
    if (parsed.pathname.startsWith(assetsPrefix)) {
      return {
        kind: "asset",
        url: `${parsed.pathname}${parsed.search}${parsed.hash}`,
      };
    }
    return { kind: "blocked" };
  }

  if (
    parsed.protocol === "http:" ||
    parsed.protocol === "https:" ||
    parsed.protocol === "mailto:"
  ) {
    return { kind: "external", url: parsed.href };
  }
  return { kind: "blocked" };
}
