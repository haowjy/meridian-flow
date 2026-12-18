import { createHash } from "node:crypto";
import { estimateTokens, READ_TOKEN_LIMIT } from "@meridian/agent-edit";
import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { documents } from "@meridian/database/schema";
import { inArray } from "drizzle-orm";
import { currentDrizzleDb, isInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import type { CollabDomain } from "../../collab/index.js";
import { LIVE_TREE } from "../../tree/index.js";
import { createContextDocumentStore } from "../context-document-store.js";

const AGENTS_MD_PATH = "AGENTS.md";
const CACHED_FILES = 500;

export interface LoadedSpaceInstruction {
  address: string;
  content: string;
  hash: string;
}

type TruncationInfo =
  | { kind: "blocks"; first: number; last: number; next: number; end: number; total: number }
  | { kind: "code" };

type CachedEntry =
  | { version: bigint; empty: true }
  | { version: bigint; empty: false; body: string; truncation?: TruncationInfo };

function cutParagraphBlocks(blocks: readonly { body: string; gap: string }[]): {
  body: string;
  truncation?: TruncationInfo;
} {
  const parts: string[] = [];
  let tokens = 0;
  let truncation: TruncationInfo | undefined;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (!block) continue;
    const part = i === 0 ? block.body : `${block.gap}${block.body}`;
    tokens += estimateTokens(part);
    if (parts.length > 0 && tokens > READ_TOKEN_LIMIT) {
      const next = i + 1;
      const total = blocks.length;
      const end = Math.min(total, next + Math.max(parts.length, 100) - 1);
      truncation = { kind: "blocks", first: 1, last: i, next, end, total };
      break;
    }
    parts.push(part);
  }
  return { body: parts.join("").trimEnd(), truncation };
}

function cutCodeText(text: string): { body: string; truncation?: TruncationInfo } {
  const trimmed = text.trimEnd();
  if (estimateTokens(trimmed) <= READ_TOKEN_LIMIT) return { body: trimmed };
  const chunks = trimmed.split("\n\n");
  const units = chunks.length > 1 ? chunks : trimmed.split("\n");
  const sep = chunks.length > 1 ? "\n\n" : "\n";
  const kept: string[] = [];
  let tokens = 0;
  for (let i = 0; i < units.length; i++) {
    const unit = units[i] ?? "";
    const part = i === 0 ? unit : `${sep}${unit}`;
    tokens += estimateTokens(part);
    if (kept.length > 0 && tokens > READ_TOKEN_LIMIT) {
      return { body: kept.join("").trimEnd(), truncation: { kind: "code" } };
    }
    kept.push(part);
  }
  return { body: kept.join("").trimEnd(), truncation: { kind: "code" } };
}

function formatEntry(
  address: string,
  body: string,
  truncation?: TruncationInfo,
): LoadedSpaceInstruction {
  let content = body;
  if (truncation?.kind === "blocks") {
    const shown =
      truncation.first === truncation.last
        ? `paragraph ${truncation.first}`
        : `paragraphs ${truncation.first}–${truncation.last}`;
    const total = truncation.total.toLocaleString("en-US");
    const limit = READ_TOKEN_LIMIT.toLocaleString("en-US");
    content = `${body}\n\n[Showing ${shown} of ${total} (~${limit}-token limit). Read on with read(${address}, in: [${truncation.next}, ${truncation.end}]).]`;
  } else if (truncation?.kind === "code") {
    const limit = READ_TOKEN_LIMIT.toLocaleString("en-US");
    content = `${body}\n\n[Truncated (~${limit}-token limit). Read on with read(${address}).]`;
  }
  const hash = createHash("sha256").update(content).digest("hex");
  return { address, content, hash };
}

export function createSpaceInstructionsReader(deps: {
  db: Database;
  documentSync: Pick<CollabDomain, "readLiveBlocks" | "hasBufferedLiveWrites">;
}) {
  const cache = new Map<string, CachedEntry>();

  function putCache(documentId: string, entry: CachedEntry) {
    cache.delete(documentId);
    cache.set(documentId, entry);
    if (cache.size > CACHED_FILES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  return async function readSpaceInstructions(input: {
    spaceId: ProjectId;
    mounts: readonly { alias: string; targetSpaceId: ProjectId }[];
  }): Promise<readonly LoadedSpaceInstruction[]> {
    const personal = input.mounts.find((mount) => mount.alias === PERSONAL_SPACE_ALIAS);
    const attached = input.mounts
      .filter((mount) => mount.alias !== PERSONAL_SPACE_ALIAS)
      .sort((a, b) => a.alias.localeCompare(b.alias));

    const targets: { spaceId: ProjectId; address: string }[] = [
      ...(personal
        ? [
            {
              spaceId: personal.targetSpaceId,
              address: `~/spaces/${PERSONAL_SPACE_ALIAS}/${AGENTS_MD_PATH}`,
            },
          ]
        : []),
      ...attached.map((mount) => ({
        spaceId: mount.targetSpaceId,
        address: `~/spaces/${mount.alias}/${AGENTS_MD_PATH}`,
      })),
      { spaceId: input.spaceId, address: AGENTS_MD_PATH },
    ];

    const resolved = await Promise.all(
      targets.map(async (target) => {
        try {
          const store = createContextDocumentStore(deps.db, {
            kind: "project",
            projectId: target.spaceId,
          });
          const match = await store.resolveDocumentAt(LIVE_TREE, AGENTS_MD_PATH);
          if (match.kind !== "found") return null;
          const doc = match.node;
          if (doc.fileType !== null) return null;
          if (doc.filetype !== "source" && doc.filetype !== "markdown") return null;
          return { address: target.address, documentId: doc.id as DocumentId };
        } catch {
          return null;
        }
      }),
    );

    const present = resolved.filter(
      (item): item is { address: string; documentId: DocumentId } => item !== null,
    );
    if (present.length === 0) return [];

    const versionRows = await currentDrizzleDb(deps.db)
      .select({ id: documents.id, seq: documents.contentSeq })
      .from(documents)
      .where(
        inArray(
          documents.id,
          present.map((item) => item.documentId),
        ),
      );
    const versions = new Map(versionRows.map((row) => [row.id, row.seq]));
    const inWrite = isInDrizzleTransaction();

    const loaded = await Promise.all(
      present.map(async ({ address, documentId }) => {
        const version = versions.get(documentId);
        const buffered = deps.documentSync.hasBufferedLiveWrites(documentId);
        if (!buffered && version !== undefined) {
          const hit = cache.get(documentId);
          if (hit && hit.version === version) {
            return hit.empty ? null : formatEntry(address, hit.body, hit.truncation);
          }
        }
        try {
          const read = await deps.documentSync.readLiveBlocks(documentId);
          if (!read.ok) return null;
          const { isCode, blocks } = read.value;
          const rawText = blocks.map((b) => b.body).join("");
          if (blocks.length === 0 || rawText.includes("\0") || rawText.trim().length === 0) {
            if (
              !inWrite &&
              !buffered &&
              version !== undefined &&
              !deps.documentSync.hasBufferedLiveWrites(documentId)
            ) {
              putCache(documentId, { version, empty: true });
            }
            return null;
          }
          const { body, truncation } = isCode
            ? cutCodeText(blocks[0]?.body ?? "")
            : cutParagraphBlocks(blocks);
          if (body.trim().length === 0) return null;
          if (
            !inWrite &&
            !buffered &&
            version !== undefined &&
            !deps.documentSync.hasBufferedLiveWrites(documentId)
          ) {
            putCache(documentId, { version, empty: false, body, truncation });
          }
          return formatEntry(address, body, truncation);
        } catch {
          return null;
        }
      }),
    );

    return loaded.filter((entry): entry is LoadedSpaceInstruction => entry !== null);
  };
}
