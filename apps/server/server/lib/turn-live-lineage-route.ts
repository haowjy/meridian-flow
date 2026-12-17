import { parseToolAddress } from "@meridian/contracts/address";
import type {
  ListTurnLiveLineageResponse,
  ProjectContextTreeScheme,
  TurnLiveLineageDocumentItem,
} from "@meridian/contracts/protocol";
import type { ThreadId, TurnId, UserId } from "@meridian/contracts/runtime";
import { createError } from "nitro/h3";
import {
  type TreePlacement,
  type TurnEditedDocument,
  type TurnTreeFolder,
  turnEditDestination,
} from "../domains/collab/domain/turn-live-lineage.js";
import { isFileAccessDenied } from "../domains/file-policy/index.js";
import { requireThreadOwner } from "../domains/threads/index.js";
import type { AppServices } from "./app.js";
import { requireRequestId } from "./request-id.js";
import { getTurnReceiptChip } from "./work-receipt-reversal.js";

type TurnLiveLineageRouteServices = {
  threads: AppServices["threadRepos"]["threads"];
  fileAccess: Pick<AppServices["fileAccess"], "authorize" | "authorizeAt">;
  documentSync: AppServices["documentSync"];
  blocks: AppServices["threadRepos"]["blocks"];
  turns: AppServices["threadRepos"]["turns"];
  works: AppServices["workRepo"];
};

export function selectTurnLiveLineageRouteServices(app: AppServices): TurnLiveLineageRouteServices {
  return {
    threads: app.threadRepos.threads,
    fileAccess: app.fileAccess,
    documentSync: app.documentSync,
    blocks: app.threadRepos.blocks,
    turns: app.threadRepos.turns,
    works: app.workRepo,
  };
}

export async function handleTurnLiveLineageRequest(
  deps: TurnLiveLineageRouteServices,
  input: { threadId: ThreadId; turnId: TurnId; userId: UserId },
): Promise<ListTurnLiveLineageResponse> {
  const threadId = requireRequestId(input.threadId, "threadId") as ThreadId;
  const turnId = requireRequestId(input.turnId, "turnId") as TurnId;
  const thread = await requireThreadOwner({ threads: deps.threads }, threadId, input.userId, {
    read: true,
  });
  const [visibleDocuments, rawReceipt] = await Promise.all([
    deps.documentSync.listEditedDocumentsForTurn(threadId, turnId).then((documents) =>
      filterAccessibleLiveLineageDocuments(deps, {
        documents,
        userId: input.userId,
      }),
    ),
    getTurnReceiptChip(deps, { threadId, turnId }),
  ]);
  const receipt =
    rawReceipt && thread.userId !== input.userId
      ? {
          ...(rawReceipt.drafts ? { drafts: rawReceipt.drafts } : {}),
          control: "view_change" as const,
          ...(rawReceipt.undone ? { undone: rawReceipt.undone } : {}),
          ...(rawReceipt.compacted ? { compacted: rawReceipt.compacted } : {}),
        }
      : rawReceipt;
  return {
    documents: visibleDocuments.length
      ? inTreeOrder(visibleDocuments).map(serializeLineageRow)
      : inTreeOrder(await deps.documentSync.listFoldersForTurn(threadId, turnId)).map(
          serializeLineageRow,
        ),
    receipt,
  };
}

async function filterAccessibleLiveLineageDocuments(
  deps: TurnLiveLineageRouteServices,
  input: { documents: TurnEditedDocument[]; userId: UserId },
): Promise<TurnEditedDocument[]> {
  const principal = { accountId: input.userId };
  const readable = await Promise.all(
    input.documents.map(async (document) => {
      let grant = document.removed
        ? await deps.fileAccess.authorize(
            principal,
            { kind: "restore", documentId: document.documentId },
            "read",
          )
        : await deps.fileAccess.authorizeAt(
            principal,
            { kind: "document", documentId: document.documentId },
            turnEditDestination(document),
            "read",
          );
      if (isFileAccessDenied(grant))
        grant = await deps.fileAccess.authorizeAt(
          principal,
          { kind: "restore", documentId: document.documentId },
          turnEditDestination(document),
          "read",
        );
      return !isFileAccessDenied(grant);
    }),
  );
  return input.documents.filter((_, index) => readable[index]);
}

function serializeLineageRow(
  row: TurnEditedDocument | TurnTreeFolder,
): TurnLiveLineageDocumentItem {
  const parsed = parseToolAddress(row.uri);
  if (!parsed) {
    throw createError({ statusCode: 500, message: "Live-lineage URI is invalid" });
  }
  const folder = "nodeId" in row;
  const draft = folder ? row.draft : row.scope === "draft" ? row.draft : null;
  return {
    documentId: folder ? row.nodeId : row.documentId,
    uri: parsed.normalized,
    path: `/${parsed.path}`,
    ...(folder ? { folder: true } : row.block ? { block: row.block } : {}),
    ...(draft ? { scope: "draft", draft } : { scope: "live" }),
    ...(row.tree ? { tree: true } : {}),
    ...(row.removed ? { removed: true } : {}),
  };
}

const SECTIONS: readonly ProjectContextTreeScheme[] = ["space", "home", "scratch", "uploads"];

function inTreeOrder<Row extends { placement?: TreePlacement; uri: string }>(rows: Row[]): Row[] {
  const section = (row: Row) => {
    const parsed = parseToolAddress(row.uri);
    if (!parsed) return SECTIONS.length;
    const scheme: ProjectContextTreeScheme =
      parsed.mount.kind === "mount" ? "space" : parsed.mount.kind;
    return SECTIONS.indexOf(scheme);
  };
  return [...rows].sort((a, b) => {
    if (!a.placement || !b.placement) return a.placement ? -1 : b.placement ? 1 : 0;
    if (section(a) !== section(b)) return section(a) - section(b);
    const depth = Math.min(a.placement.length, b.placement.length);
    for (let at = 0; at < depth; at++) {
      const left = a.placement[at] ?? "";
      const right = b.placement[at] ?? "";
      if (left !== right) return left < right ? -1 : 1;
    }
    return a.placement.length - b.placement.length;
  });
}
