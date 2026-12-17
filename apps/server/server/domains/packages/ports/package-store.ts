import type { DroppedEntry, FetchBudget } from "./package-fetcher.js";

export type StoredTreeFile = { path: string; sha256: string; size: number };
export type StoredDroppedEntry = DroppedEntry;

export type PublicSourceKind = "github";

/** A public, immutable source revision. Private sources never get a locator here. */
export type SourceTreeLocator = {
  sourceKind: PublicSourceKind;
  /** Canonical lowercase key, e.g. `haowjy/creative-writing-skills`. */
  sourceKey: string;
  /** Immutable revision id: a 40-hex commit for GitHub. */
  revision: string;
  /** Normalized relative path, `""` for the root. */
  subpath: string;
};

export type StoredTreeSummary = {
  digest: string;
  files: StoredTreeFile[];
  dropped: StoredDroppedEntry[];
  fileCount: number;
  totalBytes: number;
  archiveBytes: number;
};

export type StoredTree = StoredTreeSummary & { filesMap: Record<string, Uint8Array> };

export interface PackageStore {
  /** Content-addressed and idempotent: the archive is written before its row, so a row never points at a missing object. */
  putTree(input: {
    files: Record<string, Uint8Array>;
    dropped: StoredDroppedEntry[];
  }): Promise<StoredTreeSummary>;

  /** Charges the budget's expanded bytes and entries; undefined when no row exists, throws when the archive can't be read. */
  getTree(digest: string, budget?: FetchBudget): Promise<StoredTree | undefined>;

  findSourceTree(locator: SourceTreeLocator): Promise<string | undefined>;

  linkSourceTree(locator: SourceTreeLocator, treeDigest: string): Promise<void>;
}
