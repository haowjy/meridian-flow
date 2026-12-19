import type { DocumentId, FolderId } from "@meridian/contracts";
import { classifyDocumentKind, parseToolAddress } from "@meridian/contracts/address";
import type {
  DocumentFileType,
  Filetype,
  ProjectContextTreeScheme,
} from "@meridian/contracts/protocol";
import { entryTitle } from "@meridian/contracts/protocol";
import type { StableReferenceAuthority } from "@meridian/thread-client";
import type { TreeDirectory, TreeFile, TreeView } from "@/core/project-tree/tree-view";

export const REFERENCE_ROW_LIMIT = 20;
export const MAX_REFERENCE_QUERY_LENGTH = 80;

export type { StableReferenceAuthority };

export type DocumentReference = {
  kind: "document";
  documentId: DocumentId;
  uri: string;
  fileType: Filetype | DocumentFileType;
  authority: StableReferenceAuthority;
  label: string;
};

export type FolderReference = {
  kind: "folder";
  folderId: FolderId;
  uri: string;
  label: string;
};

export type AuthoritativeReference = DocumentReference | FolderReference;

export type ReferenceNavigationAction = {
  type: "navigate";
  writerPath: string;
  sourceId: string;
  containerId?: string;
};

export type ReferenceSelectAction<Reference extends AuthoritativeReference = DocumentReference> = {
  type: "select";
  reference: Reference;
};

type NavigationRowBase = {
  rowId: string;
  label: string;
  suffix?: string;
  location: string;
  matchAliases: readonly string[];
  action: ReferenceNavigationAction;
};

export type ReferenceRow =
  | (NavigationRowBase & { kind: "source" })
  | (NavigationRowBase & { kind: "authority"; authorityKind: "work" })
  | (NavigationRowBase & { kind: "folder" })
  | {
      kind: "file";
      rowId: string;
      label: string;
      suffix?: string;
      location: string;
      fileKind: "document" | "asset";
      mimeType?: string | null;
      /** The note's alias the query matched; the inserted link reads as this. */
      alias?: string;
      action: ReferenceSelectAction;
    }
  | {
      kind: "folder-mention";
      rowId: string;
      label: string;
      location: string;
      action: ReferenceSelectAction<FolderReference>;
    };

export type ReferenceTerminalRow = Extract<ReferenceRow, { kind: "file" | "folder-mention" }>;

export type ReferenceSource = {
  id: string;
  scheme: ProjectContextTreeScheme;
  authority: StableReferenceAuthority;
  ownerLabel: string;
};

export type ReferenceSourceView = {
  source: ReferenceSource;
  tree: Pick<TreeView, "root" | "children" | "entry" | "descendants">;
};

export function referenceSourceOf(
  source: Pick<import("@/client/query/useProjectTrees").TreeMount, "id" | "scheme" | "list"> & {
    authority:
      | { workHandle?: import("@meridian/contracts/works").WorkHandle }
      | { rootThreadRef: string }
      | { kind: "mount"; projectId: string; alias: string }
      | { kind: "contextual" };
  },
  context: { projectId: string; accountId: string; ownerLabel?: string },
): ReferenceSource {
  const { projectId, accountId } = context;
  const address = source.authority;
  const isMount = "kind" in address && address.kind === "mount";
  const authority: StableReferenceAuthority = isMount
    ? address
    : source.list.kind === "work-scratch"
      ? {
          kind: "work",
          projectId,
          workId: source.list.workId,
          workHandle: "workHandle" in address ? (address.workHandle ?? null) : null,
        }
      : source.list.kind === "lineage-scratch"
        ? {
            kind: "lineage",
            projectId,
            rootThreadId: source.list.rootThreadId,
            rootThreadRef: "rootThreadRef" in address ? address.rootThreadRef : "",
          }
        : source.list.kind === "account"
          ? { kind: "user", userId: accountId }
          : { kind: "project", projectId };
  return {
    id: source.id,
    scheme: source.scheme,
    authority,
    ownerLabel: isMount || source.list.kind === "work-scratch" ? (context.ownerLabel ?? "") : "",
  };
}

export type ReferenceKind = "document" | "asset" | "folder";

export type ReferencePolicyOptions = {
  kinds?: readonly ReferenceKind[];
  /** Documents the writer opened lately, most recent first; they lead their tier. */
  recentDocumentIds?: readonly string[];
  /** Each note's aliases, by document id. */
  aliases?: ReadonlyMap<string, readonly string[]>;
};

type RankedRow = {
  row: ReferenceRow;
  tier: number;
  primary: number;
  recent: number;
  depth: number;
  order: number;
};

export function authoritativeReferenceForFile(
  file: TreeFile,
  source: ReferenceSource,
): DocumentReference | null {
  if (classifyDocumentKind(file.path) === "comment") return null;
  const uri = referenceUriForAuthority(file.uri, source.authority);
  if (!uri) return null;
  return {
    kind: "document",
    documentId: file.documentId,
    uri,
    fileType: file.editable ? file.filetype : file.fileType,
    authority: source.authority,
    label: entryTitle(file),
  };
}

export function folderReferenceForEntry(
  dir: TreeDirectory,
  source: ReferenceSource,
): FolderReference | null {
  if (classifyDocumentKind(dir.path) === "comment") return null;
  const uri = referenceUriForAuthority(dir.uri, source.authority);
  return uri ? { kind: "folder", folderId: dir.entryId, uri, label: dir.name } : null;
}

export function locationOf(path: string): string {
  return path.split("/").filter(Boolean).slice(0, -1).join("/");
}

export function referenceRowForFile(
  file: TreeFile,
  source: ReferenceSource,
): Extract<ReferenceRow, { kind: "file" }> | null {
  const reference = authoritativeReferenceForFile(file, source);
  if (!reference) return null;
  return {
    kind: "file",
    rowId: `file:${file.documentId}`,
    label: entryTitle(file),
    ...(file.suffix ? { suffix: file.suffix } : {}),
    location: locationOf(file.path),
    fileKind: file.editable ? "document" : "asset",
    mimeType: file.editable ? null : (file.mimeType ?? null),
    action: { type: "select", reference },
  };
}

export function referenceRowForFolder(
  dir: TreeDirectory,
  source: ReferenceSource,
): Extract<ReferenceRow, { kind: "folder-mention" }> | null {
  const reference = folderReferenceForEntry(dir, source);
  if (!reference) return null;
  return {
    kind: "folder-mention",
    rowId: `folder-mention:${source.id}:${dir.entryId}`,
    label: dir.name,
    location: locationOf(dir.path),
    action: { type: "select", reference },
  };
}

export function rankReferenceRows(
  rows: readonly ReferenceRow[],
  query: string,
  options: ReferencePolicyOptions = {},
  limit = REFERENCE_ROW_LIMIT,
): ReferenceRow[] {
  if (!validReferenceQuery(query) || limit <= 0) return [];
  const needle = normalizeReferenceName(query);
  const kinds = options.kinds ? new Set(options.kinds) : null;
  const recency = new Map(options.recentDocumentIds?.map((id, at) => [id, at]));
  const ranked: RankedRow[] = [];

  rows.forEach((row, order) => {
    if (row.kind === "file" && kinds && !kinds.has(row.fileKind)) return;
    const documentId = row.kind === "file" ? row.action.reference.documentId : null;
    const match = bestNameMatch(
      row.label,
      row.kind === "file"
        ? (options.aliases?.get(row.action.reference.documentId) ?? [])
        : row.kind === "folder-mention"
          ? []
          : row.matchAliases,
      needle,
    );
    if (!match) return;
    ranked.push({
      row:
        row.kind === "file" && match.matchedAlias !== null
          ? { ...row, alias: match.matchedAlias }
          : row,
      tier: match.tier,
      // A note's alias is as good as its name; a Work or source matched by handle ranks below its name.
      primary: match.matchedAlias === null || row.kind === "file" ? 0 : 1,
      recent: (documentId ? recency.get(documentId) : undefined) ?? recency.size,
      depth: locationDepth(row),
      order,
    });
  });

  ranked.sort(
    (left, right) =>
      left.tier - right.tier ||
      left.primary - right.primary ||
      left.recent - right.recent ||
      left.depth - right.depth ||
      left.order - right.order,
  );

  const seen = new Set<string>();
  const result: ReferenceRow[] = [];
  for (const match of ranked) {
    const identity = canonicalRowIdentity(match.row);
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(match.row);
    if (result.length === limit) break;
  }
  return result;
}

export function validReferenceQuery(query: string): boolean {
  return query.length <= MAX_REFERENCE_QUERY_LENGTH && !/[\r\n[\]|]/u.test(query);
}

export function normalizeReferenceName(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function referenceUriForAuthority(
  uri: string,
  authority: StableReferenceAuthority,
): string | null {
  const address = parseToolAddress(uri);
  if (!address) return null;
  const { mount, normalized } = address;
  switch (authority.kind) {
    case "lineage":
      return mount.kind === "scratch" &&
        mount.owner?.kind === "chat" &&
        mount.owner.chatRef === authority.rootThreadRef
        ? normalized
        : null;
    case "chat":
      return mount.kind === "uploads" &&
        (authority.chatRef === null || mount.chatRef === authority.chatRef)
        ? normalized
        : null;
    case "work":
      return mount.kind === "scratch" &&
        mount.owner?.kind === "work" &&
        mount.owner.workHandle === authority.workHandle
        ? normalized
        : null;
    case "project":
      return mount.kind === "space" ? normalized : null;
    case "mount":
      return mount.kind === "mount" && mount.alias === authority.alias ? normalized : null;
    case "user":
      return mount.kind === "home" ? normalized : null;
  }
}

function locationDepth(row: ReferenceRow): number {
  if (row.kind === "source" || row.kind === "authority" || !row.location) return 0;
  return row.location.split("/").filter(Boolean).length;
}

function canonicalRowIdentity(row: ReferenceRow): string {
  if (row.kind === "file") return `file:${row.action.reference.documentId}`;
  if (row.kind === "folder-mention") return `mention:${row.action.reference.folderId}`;
  if (row.kind === "authority") return `authority:${row.action.sourceId}`;
  return `${row.kind}:${row.action.sourceId}:${row.action.containerId ?? row.action.writerPath}`;
}

function bestNameMatch(
  label: string,
  aliases: readonly string[],
  needle: string,
): { tier: number; matchedAlias: string | null } | null {
  const labelTier = lexicalTier(label, needle);
  let best: { tier: number; matchedAlias: string | null } | null =
    labelTier === null ? null : { tier: labelTier, matchedAlias: null };
  for (const alias of aliases) {
    const tier = lexicalTier(alias, needle);
    if (tier !== null && (!best || tier < best.tier)) best = { tier, matchedAlias: alias };
  }
  return best;
}

function lexicalTier(candidate: string, needle: string): number | null {
  if (!needle) return 5;
  const value = normalizeReferenceName(candidate);
  if (value === needle) return 0;
  if (value.startsWith(needle)) return 1;
  if (wordStarts(value).some((index) => value.startsWith(needle, index))) return 2;
  if (value.includes(needle)) return 3;
  return isSubsequence(needle, value) ? 4 : null;
}

function wordStarts(value: string): number[] {
  const starts: number[] = [];
  for (let index = 1; index < value.length; index += 1) {
    if (!/[\p{L}\p{N}]/u.test(value[index - 1] ?? "") && /[\p{L}\p{N}]/u.test(value[index] ?? "")) {
      starts.push(index);
    }
  }
  return starts;
}

function isSubsequence(needle: string, value: string): boolean {
  let index = 0;
  for (const character of value) {
    if (character === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return false;
}
