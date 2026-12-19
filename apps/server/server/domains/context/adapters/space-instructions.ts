import { estimateTokens, READ_TOKEN_LIMIT } from "@meridian/agent-edit";
import { PERSONAL_SPACE_ALIAS, parseToolAddress } from "@meridian/contracts/address";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import * as schema from "@meridian/database/schema";
import { sql } from "drizzle-orm";
import type {
  InstructionTarget,
  LoadedSpaceInstruction,
  SpaceInstructionsReader,
} from "../../../shared/space-instructions.js";
import type { CollabDomain } from "../../collab/index.js";
import { contextSpaceMounts, LIVE_TREE } from "../../tree/index.js";
import { createContextDocumentStore } from "../context-document-store.js";

const AGENTS_MD_PATH = "AGENTS.md";

export {
  formatFolderInstructionsSection,
  hasAttachedInstructions,
  type InstructionTarget,
  type LoadedSpaceInstruction,
  type SpaceInstructionsReader,
  stripAttachedInstructions,
} from "../../../shared/space-instructions.js";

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
  documentId: DocumentId,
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
  return { documentId, address, content };
}

interface ParsedTarget {
  documentId?: DocumentId;
  uri: string;
  path: string;
  mountKind: "space" | "mount";
  mountAlias?: string;
  mountPrefix: string;
  includeRoot: boolean;
  marksSelfShown: boolean;
}

function filterTarget(target: InstructionTarget): ParsedTarget | null {
  const parsed = parseToolAddress(target.uri);
  if (!parsed) return null;
  if (parsed.mount.kind !== "space" && parsed.mount.kind !== "mount") return null;
  const segments = parsed.path.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  if (segments[0]?.startsWith(".")) return null;
  const includeRoot = parsed.mount.kind === "mount" && parsed.mount.alias !== PERSONAL_SPACE_ALIAS;
  if (!includeRoot && segments.length < 2) return null;
  return {
    ...(target.documentId ? { documentId: target.documentId } : {}),
    uri: target.uri,
    path: parsed.path,
    mountKind: parsed.mount.kind,
    ...(parsed.mount.kind === "mount" ? { mountAlias: parsed.mount.alias } : {}),
    mountPrefix: parsed.mount.kind === "mount" ? `~/spaces/${parsed.mount.alias}/` : "",
    includeRoot,
    marksSelfShown: target.marksSelfShown === true,
  };
}

type AncestorInstructionRow = {
  target_doc_id: string;
  target_space_id: string;
  depth: number | string;
  folder_path: string;
  instruction_doc_id: string;
};

export function createSpaceInstructionsReader(deps: {
  db: Database;
  documentSync: Pick<CollabDomain, "readLiveBlocks">;
}): SpaceInstructionsReader {
  async function loadInstructionDocument(
    documentId: DocumentId,
    address: string,
  ): Promise<LoadedSpaceInstruction | null> {
    try {
      const read = await deps.documentSync.readLiveBlocks(documentId);
      if (!read.ok) return null;
      const blocks = read.value;
      const rawText = blocks.map((b) => b.body).join("");
      if (blocks.length === 0 || rawText.includes("\0") || rawText.trim().length === 0) {
        return null;
      }
      const { body, truncation } = cutParagraphBlocks(blocks);
      if (body.trim().length === 0) return null;
      return formatEntry(documentId, address, body, truncation);
    } catch {
      return null;
    }
  }

  return {
    async readRoot(input) {
      const targets: { spaceId: ProjectId; address: string }[] = [
        ...(input.personalSpaceId && input.personalSpaceId !== input.spaceId
          ? [
              {
                spaceId: input.personalSpaceId,
                address: `~/spaces/${PERSONAL_SPACE_ALIAS}/${AGENTS_MD_PATH}`,
              },
            ]
          : []),
        { spaceId: input.spaceId, address: AGENTS_MD_PATH },
      ];
      const spaceIds = targets.map((t) => t.spaceId);
      const rows = (await deps.db.execute(sql`
        SELECT tl.project_id::text AS project_id, n.id::text AS document_id
        FROM ${schema.treeLists} tl
        JOIN ${schema.treeNodes} n ON n.list_id = tl.id
        WHERE tl.project_id = ANY(string_to_array(${spaceIds.join(",")}, ',')::uuid[])
          AND n.parent_id IS NULL
          AND n.segment = ${AGENTS_MD_PATH}
          AND n.kind = 'document'
          AND n.file_type = 'markdown'
          AND n.kind_in_tree = 'normal'
          AND n.trash_record IS NULL
      `)) as unknown as Array<{ project_id: string; document_id: string }>;

      const docBySpace = new Map(
        rows.map((row) => [row.project_id, row.document_id as DocumentId]),
      );
      const loaded = await Promise.all(
        targets.map((target) => {
          const docId = docBySpace.get(target.spaceId);
          return docId ? loadInstructionDocument(docId, target.address) : Promise.resolve(null);
        }),
      );
      return loaded.filter((entry): entry is LoadedSpaceInstruction => entry !== null);
    },

    async readForTargets(input) {
      const eligible = input.targets
        .map(filterTarget)
        .filter((target): target is ParsedTarget => target !== null);
      if (eligible.length === 0) return { instructions: [], seenIds: [] };

      let mounts: readonly { alias: string; targetSpaceId: ProjectId }[] | undefined;
      const resolveUriOnly = async (target: ParsedTarget): Promise<DocumentId | undefined> => {
        if (target.documentId) return target.documentId;
        try {
          if (target.mountKind === "space") {
            const store = createContextDocumentStore(deps.db, {
              kind: "project",
              projectId: input.spaceId,
            });
            const view = input.draftId
              ? ({ kind: "draft", draftId: input.draftId } as const)
              : LIVE_TREE;
            const match = await store.resolveDocumentAt(view, target.path);
            return match.kind === "found" ? (match.node.id as DocumentId) : undefined;
          }
          mounts ??= await contextSpaceMounts(deps.db, input.spaceId, input.userId);
          const mount = mounts.find((m) => m.alias === target.mountAlias);
          if (!mount) return undefined;
          const store = createContextDocumentStore(deps.db, {
            kind: "project",
            projectId: mount.targetSpaceId,
          });
          const match = await store.resolveDocumentAt(LIVE_TREE, target.path);
          return match.kind === "found" ? (match.node.id as DocumentId) : undefined;
        } catch {
          return undefined;
        }
      };

      const resolved: (ParsedTarget & { documentId: DocumentId })[] = [];
      for (const target of eligible) {
        const documentId = await resolveUriOnly(target);
        if (documentId) resolved.push({ ...target, documentId });
      }
      if (resolved.length === 0) return { instructions: [], seenIds: [] };

      const docIds = [...new Set(resolved.map((t) => t.documentId))];
      const draftId = input.draftId ?? null;
      const rows = (await deps.db.execute(sql`
        WITH RECURSIVE
          ancestors AS (
            SELECT
              seed.doc_id AS target_doc_id,
              COALESCE(d.list_id, t.list_id) AS list_id,
              CASE WHEN d.id IS NOT NULL THEN d.parent_id ELSE t.parent_id END AS cur_id,
              ARRAY[]::uuid[] AS folder_ids,
              ARRAY[]::text[] AS folder_segments,
              0 AS depth
            FROM unnest(string_to_array(${docIds.join(",")}, ',')::uuid[]) AS seed(doc_id)
            LEFT JOIN ${schema.draftTreeNodes} d
              ON ${draftId}::text IS NOT NULL AND d.draft_id = ${draftId}::text AND d.id = seed.doc_id
            LEFT JOIN ${schema.treeNodes} t ON t.id = seed.doc_id
            WHERE COALESCE(d.id, t.id) IS NOT NULL
            UNION ALL
            SELECT
              anc.target_doc_id,
              anc.list_id,
              CASE WHEN dp.id IS NOT NULL THEN dp.parent_id ELSE tp.parent_id END,
              ARRAY[anc.cur_id] || anc.folder_ids,
              ARRAY[COALESCE(dp.segment, tp.segment)] || anc.folder_segments,
              anc.depth + 1
            FROM ancestors anc
            LEFT JOIN ${schema.draftTreeNodes} dp
              ON ${draftId}::text IS NOT NULL AND dp.draft_id = ${draftId}::text AND dp.id = anc.cur_id
            LEFT JOIN ${schema.treeNodes} tp ON tp.id = anc.cur_id
            WHERE anc.cur_id IS NOT NULL
              AND COALESCE(dp.kind, tp.kind) = 'folder'
              AND COALESCE(dp.list_id, tp.list_id) = anc.list_id
              AND anc.depth < 64
          ),
          chains AS (
            SELECT target_doc_id, list_id, folder_ids, folder_segments
            FROM ancestors
            WHERE cur_id IS NULL
          ),
          slots AS (
            SELECT
              c.target_doc_id,
              c.list_id,
              tl.project_id AS target_space_id,
              NULL::uuid AS parent_id,
              ''::text AS folder_path,
              0 AS depth
            FROM chains c
            JOIN ${schema.treeLists} tl ON tl.id = c.list_id
            WHERE tl.project_id IS NOT NULL
            UNION ALL
            SELECT
              c.target_doc_id,
              c.list_id,
              tl.project_id AS target_space_id,
              c.folder_ids[idx] AS parent_id,
              array_to_string(c.folder_segments[1:idx], '/') AS folder_path,
              idx AS depth
            FROM chains c
            JOIN ${schema.treeLists} tl ON tl.id = c.list_id
            CROSS JOIN LATERAL generate_subscripts(c.folder_ids, 1) AS idx
            WHERE tl.project_id IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM generate_series(1, idx) AS k
                WHERE left(c.folder_segments[k], 1) = '.'
              )
          )
        SELECT
          s.target_doc_id::text AS target_doc_id,
          s.target_space_id::text AS target_space_id,
          s.depth AS depth,
          s.folder_path AS folder_path,
          n.id::text AS instruction_doc_id
        FROM slots s
        -- Two branches instead of an OR on parent_id, so each probe stays on tree_nodes_walk.
        CROSS JOIN LATERAL (
          SELECT root.id FROM ${schema.treeNodes} root
          WHERE s.parent_id IS NULL
            AND root.list_id = s.list_id
            AND root.parent_id IS NULL
            AND root.segment = ${AGENTS_MD_PATH}
          UNION ALL
          SELECT child.id FROM ${schema.treeNodes} child
          WHERE child.list_id = s.list_id
            AND child.parent_id = s.parent_id
            AND child.segment = ${AGENTS_MD_PATH}
        ) found
        JOIN ${schema.treeNodes} n ON n.id = found.id
        LEFT JOIN ${schema.treeNodes} live_parent
          ON s.parent_id IS NOT NULL
         AND live_parent.id = s.parent_id
         AND live_parent.list_id = s.list_id
        WHERE n.kind = 'document'
          AND n.file_type = 'markdown'
          AND n.kind_in_tree = 'normal'
          AND n.trash_record IS NULL
          AND (
            s.parent_id IS NULL
            OR (live_parent.id IS NOT NULL AND live_parent.trash_record IS NULL AND live_parent.kind_in_tree = 'normal')
          )
        ORDER BY s.depth ASC
      `)) as unknown as AncestorInstructionRow[];

      if (rows.length === 0) return { instructions: [], seenIds: [] };

      const rowsByTarget = new Map<string, AncestorInstructionRow[]>();
      for (const row of rows) {
        const list = rowsByTarget.get(row.target_doc_id);
        if (list) list.push(row);
        else rowsByTarget.set(row.target_doc_id, [row]);
      }

      const targetDocIds = new Set<string>(resolved.map((t) => t.documentId));
      const selfShownDocIds = new Set<string>(
        resolved.filter((t) => t.marksSelfShown).map((t) => t.documentId),
      );
      const candidates = new Map<DocumentId, string>();
      const selfTouchIds = new Set<DocumentId>();

      for (const target of resolved) {
        const matched = rowsByTarget.get(target.documentId) ?? [];
        for (const row of matched) {
          const depth = Number(row.depth);
          if (depth === 0 && !target.includeRoot) continue;
          const instrId = row.instruction_doc_id as DocumentId;
          if (targetDocIds.has(instrId)) {
            if (selfShownDocIds.has(instrId)) selfTouchIds.add(instrId);
            continue;
          }
          if (!candidates.has(instrId)) {
            const rel = row.folder_path ? `${row.folder_path}/${AGENTS_MD_PATH}` : AGENTS_MD_PATH;
            candidates.set(instrId, `${target.mountPrefix}${rel}`);
          }
        }
      }

      if (candidates.size === 0 && selfTouchIds.size === 0) {
        return { instructions: [], seenIds: [] };
      }

      const allCandidateIds = [...new Set([...candidates.keys(), ...selfTouchIds])];
      const alreadyShown = await input.alreadyShown(allCandidateIds);
      const toLoad = [...candidates.entries()].filter(([docId]) => !alreadyShown.has(docId));
      const unshownSelfTouch = [...selfTouchIds].filter((docId) => !alreadyShown.has(docId));

      const loaded = await Promise.all(
        toLoad.map(([docId, address]) => loadInstructionDocument(docId, address)),
      );
      const instructions = loaded.filter(
        (entry): entry is LoadedSpaceInstruction => entry !== null,
      );
      const seenIds = [...instructions.map((entry) => entry.documentId), ...unshownSelfTouch];
      return { instructions, seenIds };
    },
  };
}
