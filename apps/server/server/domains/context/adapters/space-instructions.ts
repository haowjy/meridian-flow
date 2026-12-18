import { createHash } from "node:crypto";
import { estimateTokens, READ_TOKEN_LIMIT } from "@meridian/agent-edit";
import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import type { CollabDomain } from "../../collab/index.js";
import { LIVE_TREE } from "../../tree/index.js";
import { createContextDocumentStore } from "../context-document-store.js";

const AGENTS_MD_PATH = "AGENTS.md";

export interface LoadedSpaceInstruction {
  address: string;
  content: string;
  hash: string;
}

type TruncationInfo = {
  first: number;
  last: number;
  next: number;
  end: number;
  total: number;
};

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
      truncation = { first: 1, last: i, next, end, total };
      break;
    }
    parts.push(part);
  }
  return { body: parts.join("").trimEnd(), truncation };
}

function formatEntry(
  address: string,
  body: string,
  truncation?: TruncationInfo,
): LoadedSpaceInstruction {
  let content = body;
  if (truncation) {
    const shown =
      truncation.first === truncation.last
        ? `paragraph ${truncation.first}`
        : `paragraphs ${truncation.first}–${truncation.last}`;
    const total = truncation.total.toLocaleString("en-US");
    const limit = READ_TOKEN_LIMIT.toLocaleString("en-US");
    content = `${body}\n\n[Showing ${shown} of ${total} (~${limit}-token limit). Read on with read(${address}, in: [${truncation.next}, ${truncation.end}]).]`;
  }
  const hash = createHash("sha256").update(content).digest("hex");
  return { address, content, hash };
}

export function createSpaceInstructionsReader(deps: {
  db: Database;
  documentSync: Pick<CollabDomain, "readLiveBlocks">;
}) {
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

    const loaded = await Promise.all(
      targets.map(async (target) => {
        try {
          const store = createContextDocumentStore(deps.db, {
            kind: "project",
            projectId: target.spaceId,
          });
          const match = await store.resolveDocumentAt(LIVE_TREE, AGENTS_MD_PATH);
          if (match.kind !== "found") return null;
          const doc = match.node;
          if (doc.fileType !== null || doc.filetype !== "markdown") return null;
          const read = await deps.documentSync.readLiveBlocks(doc.id as DocumentId);
          if (!read.ok) return null;
          const blocks = read.value;
          const rawText = blocks.map((b) => b.body).join("");
          if (blocks.length === 0 || rawText.includes("\0") || rawText.trim().length === 0) {
            return null;
          }
          const { body, truncation } = cutParagraphBlocks(blocks);
          if (body.trim().length === 0) return null;
          return formatEntry(target.address, body, truncation);
        } catch {
          return null;
        }
      }),
    );

    return loaded.filter((entry): entry is LoadedSpaceInstruction => entry !== null);
  };
}
