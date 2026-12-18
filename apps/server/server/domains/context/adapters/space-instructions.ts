import { createHash } from "node:crypto";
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
const MAX_INSTRUCTION_FILE_BYTES = 16 * 1024;
const CACHED_FILES = 500;

export interface LoadedSpaceInstruction {
  address: string;
  content: string;
  hash: string;
}

type CachedEntry =
  | { version: bigint; empty: true }
  | { version: bigint; empty: false; body: string; truncated: boolean };

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString("utf8");
}

function formatEntry(address: string, body: string, truncated: boolean): LoadedSpaceInstruction {
  const content = truncated
    ? `${body}\n\n[Truncated at 16 KiB; read \`${address}\` for the rest.]`
    : body;
  const hash = createHash("sha256").update(content).digest("hex");
  return { address, content, hash };
}

export function createSpaceInstructionsReader(deps: {
  db: Database;
  documentSync: Pick<CollabDomain, "readAsMarkdown" | "hasBufferedLiveWrites">;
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
            return hit.empty ? null : formatEntry(address, hit.body, hit.truncated);
          }
        }
        try {
          const read = await deps.documentSync.readAsMarkdown(documentId);
          if (!read.ok) return null;
          const raw = read.value;
          if (raw.includes("\0") || raw.trim().length === 0) {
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
          const trimmed = raw.trimEnd();
          const truncated = Buffer.byteLength(trimmed, "utf8") > MAX_INSTRUCTION_FILE_BYTES;
          const body = truncated ? truncateUtf8(trimmed, MAX_INSTRUCTION_FILE_BYTES) : trimmed;
          if (
            !inWrite &&
            !buffered &&
            version !== undefined &&
            !deps.documentSync.hasBufferedLiveWrites(documentId)
          ) {
            putCache(documentId, { version, empty: false, body, truncated });
          }
          return formatEntry(address, body, truncated);
        } catch {
          return null;
        }
      }),
    );

    return loaded.filter((entry): entry is LoadedSpaceInstruction => entry !== null);
  };
}
