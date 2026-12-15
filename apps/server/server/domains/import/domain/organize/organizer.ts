import {
  ASSETS_ROOT,
  type DraftId,
  IMPORT_AREAS,
  importAreaPath,
  importNodeId,
  ORIGINALS_ROOT,
  type WorkId,
} from "@meridian/contracts";
import { isReservedCommentPath, parseToolAddress } from "@meridian/contracts/address";
import { sourcePathOf } from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { PassageQuote } from "@meridian/markup/comments";
import { chunks } from "../../../../shared/chunks.js";
import type {
  DocumentProjectionRefresher,
  ImportLinkBinder,
  MarkdownDocumentStore,
} from "../../../collab/index.js";
import type {
  ContextImportRead,
  ContextImportReveal,
  ImportRevealNode,
} from "../../../context/index.js";
import {
  convertDocx,
  type DocxComment,
  decodeText,
  type ImagePreviewFailureReason,
} from "../../../file-intake/index.js";
import type { ObjectStorePort } from "../../../storage/index.js";
import type {
  EntryAhead,
  ImportEntry,
  ImportRecord,
  ImportRepository,
} from "../../ports/import-repository.js";
import type { OrganizeClaim, OrganizeQueue } from "../../ports/organize-queue.js";
import { createLinkIndex, type ImportLinkCandidate } from "../link-index.js";
import { convertNote, respell } from "../note-conversion.js";
import { derivedNodePath, plannedRoots } from "../plan.js";
import { stagingKeyTime } from "../staging-key.js";
import { buildOrganizedTree, type OrganizedTree } from "./organize-tree.js";
import { prepareImportEntries } from "./prepare.js";

const BUILD_NODES = 500;
const BUILD_BYTES = 16 * 1024 * 1024;
const MAX_FAILED_PASSES = 5;
const retryDelayMs = (attempts: number) => 10_000 * 2 ** (attempts - 1);

export interface DocxImportFinishingPort {
  resolveActiveWorkDraft(
    projectId: string,
    workId: WorkId,
  ): Promise<{ workId: WorkId; draftId: DraftId } | null>;
  importDocxComments(input: {
    projectId: string;
    userId: string;
    importId: string;
    entryId: string;
    documentId: DocumentId;
    comments: readonly DocxComment[];
    anchorTarget: "original" | "accepted";
    fallbackDate: string;
  }): Promise<{ draftAnchors: { commentId: DocumentId; quote: PassageQuote }[] }>;
  writeTrackedChangesDraft(input: {
    projectId: string;
    userId: string;
    workId: WorkId;
    draftId: DraftId;
    documentId: DocumentId;
    markdown: string;
    draftAnchors: readonly { commentId: DocumentId; quote: PassageQuote }[];
  }): Promise<void>;
  acceptTrackedChangesInLive(input: {
    projectId: string;
    userId: string;
    documentId: DocumentId;
    markdown: string;
  }): Promise<void>;
}

type OrganizerDeps = {
  repository: ImportRepository;
  queue: OrganizeQueue;
  objects: ObjectStorePort;
  read(record: ImportRecord): ContextImportRead;
  binder: ImportLinkBinder;
  documents: Pick<MarkdownDocumentStore, "encodeSeed" | "installSeeds"> &
    Pick<DocumentProjectionRefresher, "refreshDocumentProjection">;
  reveal: ContextImportReveal;
  diagnostic(cause: unknown, detail: Record<string, unknown>): void;
  previewFailed(reason: ImagePreviewFailureReason): void;
  attachImportedComments?(commentIds: readonly DocumentId[]): Promise<void>;
  docxFinishing?: DocxImportFinishingPort;
};

function uriMap(tree: OrganizedTree): Map<string, string> {
  const nodes = new Map(tree.nodes.map((node) => [node.id, node]));
  const destinations = new Map(tree.placement.destinations.map((row) => [row.area, row]));
  const memo = new Map<string, string>();
  const uri = (id: string): string => {
    const known = memo.get(id);
    if (known) return known;
    const node = nodes.get(id);
    if (!node?.area) throw new Error(`Import node has no area: ${id}`);
    const parent = node.parentId ? nodes.get(node.parentId) : null;
    const base = parent
      ? uri(parent.id)
      : (destinations.get(node.area)?.uri ?? importAreaPath(node.area));
    const value = `${base.replace(/\/$/, "")}/${node.segment ?? node.filename}${node.kind === "folder" ? "/" : ""}`;
    memo.set(id, value);
    return value;
  };
  for (const node of tree.nodes) uri(node.id);
  return memo;
}

async function readText(objects: ObjectStorePort, key: string): Promise<string> {
  const result = await objects.get(key);
  if (!result.ok) throw new Error(`Prepared import object is unavailable: ${key}`);
  return decodeText(result.value.bytes) ?? Buffer.from(result.value.bytes).toString("utf8");
}

export function createImportOrganizer(deps: OrganizerDeps) {
  async function recordNoProgress(claim: OrganizeClaim): Promise<number> {
    const result = await deps.repository.organizeTransaction(claim, async (locked) => {
      const attempts = locked.claimsWithoutProgress + 1;
      const now = await deps.repository.now();
      await deps.repository.update(locked.id, {
        claimsWithoutProgress: attempts,
        lastActivityAt: now,
        ...(attempts >= MAX_FAILED_PASSES
          ? {
              state: "failed" as const,
              reason: "organize_failed" as const,
              finishedAt: now,
              leaseToken: null,
              leaseUntil: null,
            }
          : {}),
      });
      return attempts;
    });
    return result.kind === "committed" ? result.value : 0;
  }
  async function storePlacement(claim: OrganizeClaim, tree: OrganizedTree): Promise<boolean> {
    const result = await deps.repository.organizeTransaction(claim, async (locked) => {
      if (locked.placement !== null) return;
      await deps.repository.update(locked.id, {
        placement: tree.placement,
        fellBack: locked.fellBack || tree.placement.destinations.some((row) => row.fellBack),
      });
    });
    return result.kind === "committed";
  }

  async function prepareBuild(
    record: ImportRecord,
    tree: OrganizedTree,
    entries: readonly ImportEntry[],
    read: ContextImportRead,
  ) {
    const uris = uriMap(tree);
    const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
    const planned = new Set(
      tree.nodes
        .filter((node) => node.state === "planned" && node.kind !== "folder")
        .map((node) => node.id as DocumentId),
    );
    const roots = new Map(
      plannedRoots({ roots: record.roots } as never).map((root) => [root.rootId, root]),
    );
    // Loose files dropped together link to each other, apart from any folder dropped with them.
    const loosePool = [...roots.values()].find((root) => root.kind === "file")?.rootId;
    const selected: ImportLinkCandidate[] = tree.nodes.flatMap((node) =>
      node.state === "planned" && node.kind !== "folder"
        ? [
            {
              id: node.id,
              uri: uris.get(node.id) ?? "",
              path: node.path || node.filename,
              rootId:
                roots.get(node.rootId)?.kind === "file" ? (loosePool ?? node.rootId) : node.rootId,
              aliases: node.aliases ?? [],
              kind: node.kind,
              filetype: node.filetype,
            },
          ]
        : [],
    );
    const existing: ImportLinkCandidate[] = (await read.linkCandidates()).map((candidate) => ({
      ...candidate,
      rootId: null,
      kind: "note",
    }));
    return {
      uris,
      planned,
      entriesById,
      pending: tree.nodes.filter(
        (node) => node.state === "planned" && entriesById.get(node.id)?.state === "received",
      ),
      index: createLinkIndex(selected, existing),
      selectedById: new Map(selected.map((candidate) => [candidate.id, candidate])),
      roots,
    };
  }

  async function buildBatch(
    claim: OrganizeClaim,
    record: ImportRecord,
    projectId: string,
    build: Awaited<ReturnType<typeof prepareBuild>>,
    offset: number,
  ): Promise<number> {
    const { entriesById, index, pending, planned, roots, selectedById, uris } = build;
    const batch = [] as typeof pending;
    const seeds = [] as { documentId: DocumentId; state: Uint8Array }[];
    const aheads = [] as { id: string; ahead: EntryAhead }[];
    let bytes = 0;
    for (const node of pending.slice(offset, offset + BUILD_NODES)) {
      if (node.kind === "folder") {
        batch.push(node);
        continue;
      }
      const entry = entriesById.get(node.id);
      if (entry?.kind !== "file" || !entry.receipt)
        throw new Error(`Import node has no receipt: ${node.id}`);
      if (!node.area) throw new Error(`Import node has no area: ${node.id}`);
      if (node.kind === "binary") {
        batch.push(node);
        continue;
      }
      const origin = {
        type: "import" as const,
        userId: record.userId,
        source: "upload",
        filename: node.filename,
      };
      const text = await readText(deps.objects, entry.convertedKey ?? entry.receipt.objectKey);
      let state: Uint8Array;
      let ahead: EntryAhead;
      if (node.kind === "code") {
        const content = deps.binder.bindPlannedCode(node.id as DocumentId, node.filetype, text);
        state = deps.documents.encodeSeed(content, origin);
        ahead = { aheadMints: [] };
      } else {
        const source = selectedById.get(node.id);
        if (!source) throw new Error(`Import note has no link candidate: ${node.id}`);
        const root = roots.get(node.rootId);
        const converted = convertNote(text, {
          source,
          index,
          attachmentFolder: root?.settings.attachmentFolderPath ?? "",
          aheadFolder: importAreaPath(node.area),
        });
        const bound = await deps.binder.bindPlannedMarkdown({
          holder: {
            documentId: node.id as DocumentId,
            uri: uris.get(node.id) ?? "",
            projectId,
            filetype: node.filetype,
          },
          markdown: converted.template,
          targets: converted.targets as ReadonlyMap<number, DocumentId>,
          hrefs: respell(converted, uris),
          planned,
        });
        state = deps.documents.encodeSeed(bound.content, origin);
        ahead = { aheadMints: [...bound.aheadMints] };
      }
      const stagedBytes = state.byteLength + Buffer.byteLength(JSON.stringify(ahead), "utf8");
      if (batch.length && bytes + stagedBytes > BUILD_BYTES) break;
      batch.push(node);
      seeds.push({ documentId: node.id as DocumentId, state });
      aheads.push({ id: node.id, ahead });
      bytes += stagedBytes;
    }
    const result = await deps.repository.organizeTransaction(claim, async (locked) => {
      await deps.documents.installSeeds(seeds);
      await deps.repository.writeAhead(locked.id, aheads);
      await deps.repository.transitionEntries(
        locked.id,
        ["received"],
        { state: "prepared" },
        batch.map((node) => node.id),
      );
      const counts = await deps.repository.refreshCounts(locked.id);
      await deps.repository.update(locked.id, {
        counts,
        lastActivityAt: await deps.repository.now(),
      });
      return batch.length;
    });
    return result.kind === "committed" ? result.value : 0;
  }

  function revealNodes(
    projectId: string,
    importId: string,
    roots: readonly ImportRecord["roots"][number][],
    tree: OrganizedTree,
    entriesById: ReadonlyMap<string, ImportEntry>,
    aheads: ReadonlyMap<string, EntryAhead>,
  ): ImportRevealNode[] {
    const rootsById = new Map(roots.map((root) => [root.rootId, root]));
    return tree.nodes.flatMap((node): ImportRevealNode[] => {
      if (node.state !== "planned") return [];
      if (!node.area) throw new Error(`Import node has no area: ${node.id}`);
      const base = { id: node.id, area: node.area, parentId: node.parentId };
      if (node.kind === "folder") return [{ ...base, kind: "folder", name: node.name }];
      const entry = entriesById.get(node.id);
      const receipt = entry?.receipt;
      if (!receipt) throw new Error(`Import node has no receipt: ${node.id}`);
      if (node.kind === "binary")
        return [
          {
            ...base,
            kind: "file",
            name: node.filename,
            blob: {
              storageKey: receipt.storageUrl,
              mime: receipt.facts.mimeType,
              size: receipt.receivedSize,
              ...(receipt.hasPreview ? { hasPreview: true } : {}),
              ...(receipt.imageDimensions ? { imageDimensions: receipt.imageDimensions } : {}),
              ...(receipt.hasPreview && receipt.previewDimensions
                ? { previewDimensions: receipt.previewDimensions }
                : {}),
            },
          },
        ];
      const ahead = aheads.get(node.id);
      if (!ahead) throw new Error(`Import node has no first text: ${node.id}`);
      let original: Extract<ImportRevealNode, { kind: "document" }>["original"];
      if (receipt.facts.kind === "docx" && entry.reason !== "kept_as_file") {
        const originalFilename =
          entry.selection.path.split("/").at(-1) ||
          rootsById.get(node.rootId)?.name ||
          `${receipt.facts.name}.docx`;
        original = {
          id: importNodeId({
            projectId,
            importId,
            rootId: node.rootId,
            kind: "derived",
            path: derivedNodePath(entry.id, `${ORIGINALS_ROOT}/${originalFilename}`),
          }),
          storageUrl: receipt.storageUrl,
          filename: originalFilename,
          mimeType: receipt.facts.mimeType,
          sizeBytes: receipt.receivedSize,
        };
      } else if (entry.selection.derivedRole === "epub_chapter" && entry.selection.derivedFrom) {
        const epubEntry = entriesById.get(entry.selection.derivedFrom);
        const epubReceipt = epubEntry?.kind === "file" ? epubEntry.receipt : null;
        if (epubEntry && epubReceipt && epubEntry.reason !== "kept_as_file") {
          const originalFilename =
            epubEntry.selection.path.split("/").at(-1) ||
            rootsById.get(epubEntry.selection.rootId)?.name ||
            `${epubReceipt.facts.name}.epub`;
          original = {
            id: importNodeId({
              projectId,
              importId,
              rootId: epubEntry.selection.rootId,
              kind: "derived",
              path: derivedNodePath(epubEntry.id, `${ORIGINALS_ROOT}/${originalFilename}`),
            }),
            storageUrl: epubReceipt.storageUrl,
            filename: originalFilename,
            mimeType: epubReceipt.facts.mimeType,
            sizeBytes: epubReceipt.receivedSize,
          };
        }
      }
      return [
        {
          ...base,
          kind: "document",
          name: node.filename,
          filetype: node.filetype,
          aheadMints: ahead.aheadMints,
          ...(original ? { original } : {}),
        },
      ];
    });
  }

  async function finish(
    claim: OrganizeClaim,
    record: ImportRecord,
    signal: AbortSignal,
  ): Promise<number> {
    const projectId = record.projectId;
    if (!projectId) throw new Error("Import project is unavailable");
    const entries = await deps.repository.entries(record.id);
    const documentIds = entries.flatMap((entry) =>
      entry.kind === "file" &&
      entry.state === "organized" &&
      entry.receipt &&
      entry.reason !== "kept_as_file" &&
      entry.receipt.facts.kind !== "binary" &&
      entry.receipt.facts.kind !== "epub"
        ? [entry.id as DocumentId]
        : [],
    );
    for (const batch of chunks(documentIds, 8)) {
      if (signal.aborted) return 0;
      await Promise.all(
        batch.map((documentId) => deps.documents.refreshDocumentProjection({ documentId })),
      );
    }
    if (deps.attachImportedComments) {
      const commentIds = entries.flatMap((entry) =>
        entry.kind === "file" &&
        entry.state === "organized" &&
        entry.receipt &&
        entry.reason !== "kept_as_file" &&
        entry.receipt.facts.filetype === "markdown" &&
        isReservedCommentPath(entry.selection.path)
          ? [entry.id as DocumentId]
          : [],
      );
      if (commentIds.length > 0) await deps.attachImportedComments(commentIds);
    }
    if (deps.docxFinishing) {
      const docxEntries = entries.filter(
        (entry): entry is Extract<ImportEntry, { kind: "file" }> =>
          entry.kind === "file" &&
          entry.state === "organized" &&
          entry.receipt !== null &&
          entry.receipt.facts.kind === "docx" &&
          entry.reason !== "kept_as_file",
      );
      if (docxEntries.length > 0) {
        const imagePrefixByDocx = new Map<string, string>();
        for (const entry of entries) {
          const parentId = entry.selection.derivedFrom;
          if (!parentId || imagePrefixByDocx.has(parentId)) continue;
          const filename = entry.selection.path.split("/").at(-1) ?? "";
          const match = filename.match(/^(.*)image-\d+\.[^.]+$/);
          if (match) imagePrefixByDocx.set(parentId, match[1] ?? "");
        }
        const activeWork = record.workId
          ? await deps.docxFinishing.resolveActiveWorkDraft(projectId, record.workId)
          : null;
        for (const entry of docxEntries) {
          if (signal.aborted) return 0;
          const receipt = entry.receipt!;
          const original = await deps.objects.get(receipt.objectKey);
          if (!original.ok) throw new Error(`Could not read import object ${receipt.objectKey}`);
          const imagePrefix = imagePrefixByDocx.get(entry.id) ?? `${receipt.facts.name}-`;
          const converted = await convertDocx(original.value.bytes, {
            imageFolder: `/${ASSETS_ROOT}`,
            imagePrefix,
          });
          const documentId = entry.id as DocumentId;

          const workInvalidated =
            converted.hasTrackedChanges &&
            record.workId !== null &&
            activeWork === null &&
            entry.reason !== "tracked_changes_accepted";
          if (workInvalidated) {
            await deps.docxFinishing.acceptTrackedChangesInLive({
              projectId,
              userId: record.userId,
              documentId,
              markdown: converted.markdownAccepted,
            });
            // Record the Live rewrite now so a retried finish cannot overwrite edits made since.
            const recorded = await deps.repository.organizeTransaction(claim, (locked) =>
              deps.repository.updateEntries(locked.id, [
                { id: entry.id, patch: { reason: "tracked_changes_accepted" } },
              ]),
            );
            if (recorded.kind !== "committed") return 0;
          }

          const anchorTarget =
            converted.hasTrackedChanges && activeWork !== null ? "original" : "accepted";
          const fallbackDate =
            converted.documentModifiedAt ?? (record.revealedAt ?? new Date()).toISOString();

          let draftAnchors: { commentId: DocumentId; quote: PassageQuote }[] = [];
          if (converted.comments.length > 0) {
            ({ draftAnchors } = await deps.docxFinishing.importDocxComments({
              projectId,
              userId: record.userId,
              importId: record.id,
              entryId: entry.id,
              documentId,
              comments: converted.comments,
              anchorTarget,
              fallbackDate,
            }));
          }

          if (converted.hasTrackedChanges && activeWork !== null) {
            await deps.docxFinishing.writeTrackedChangesDraft({
              projectId,
              userId: record.userId,
              workId: activeWork.workId,
              draftId: activeWork.draftId,
              documentId,
              markdown: converted.markdownAccepted,
              draftAnchors,
            });
          }
        }
      }
    }
    if (signal.aborted) return 0;
    const finished = await deps.repository.organizeTransaction(claim, async (locked) => {
      if (locked.state !== "finishing") return;
      const counts = await deps.repository.refreshCounts(locked.id);
      const now = await deps.repository.now();
      await deps.repository.update(locked.id, {
        state: "finished",
        counts,
        finishedAt: now,
        lastActivityAt: now,
        leaseToken: null,
        leaseUntil: null,
      });
    });
    return finished.kind === "committed" ? 1 : 0;
  }

  async function organize(claim: OrganizeClaim, signal: AbortSignal): Promise<number> {
    let record = await deps.repository.read(claim.importId);
    if (!record) return 0;
    if (record.state === "finishing") return finish(claim, record, signal);
    if (record.state !== "organizing") return 0;
    const projectId = record.projectId;
    if (!projectId) throw new Error("Import project is unavailable");
    const entries = await deps.repository.entries(record.id);
    const activeWork =
      record.workId && deps.docxFinishing
        ? await deps.docxFinishing.resolveActiveWorkDraft(projectId, record.workId)
        : null;
    const prepared = await prepareImportEntries(deps, {
      importId: record.id,
      projectId,
      entries,
      hasActiveWork: activeWork !== null,
    });
    if (prepared.patches.length) {
      const applied = await deps.repository.organizeTransaction(claim, async (locked) => {
        const now = await deps.repository.now();
        if (
          prepared.createdKeys.some((key) => stagingKeyTime(key) < now.getTime() - 60 * 60 * 1000)
        )
          throw new Error("Prepared import object key is too old");
        await deps.repository.updateEntries(locked.id, prepared.patches);
        await deps.repository.addDerivedEntries(locked.id, prepared.reconverted, prepared.derived);
      });
      if (applied.kind !== "committed") return 0;
    }
    const refreshed = await deps.repository.read(record.id);
    if (!refreshed) return 0;
    record = refreshed;
    const durableEntries = await deps.repository.entries(record.id);
    const parsed = parseToolAddress(record.destinationUri);
    const source = parsed && sourcePathOf(parsed);
    if (!source) throw new Error("Import destination is invalid");
    const read = deps.read(record);
    const fixed = record.placement ?? undefined;
    const tree = await buildOrganizedTree({
      record,
      entries: durableEntries,
      destinations: fixed
        ? fixed.destinations.map((destination) => ({ ...destination, children: [] }))
        : await read.destinations({
            destinationUri: record.destinationUri,
            folderId: record.folderId,
            areas: IMPORT_AREAS,
          }),
      ...(fixed ? { fixed } : {}),
    });
    if (!fixed && !(await storePlacement(claim, tree))) return 0;
    const build = await prepareBuild(record, tree, durableEntries, read);
    let built = 0;
    while (!signal.aborted && built < build.pending.length) {
      const batch = await buildBatch(claim, record, projectId, build, built);
      if (!batch) break;
      built += batch;
    }
    if (signal.aborted) return built;
    const revealed = await deps.repository.organizeTransaction(claim, async (locked) => {
      const revealedNodes = revealNodes(
        projectId,
        locked.id,
        locked.roots,
        tree,
        build.entriesById,
        await deps.repository.readAhead(locked.id),
      );
      await deps.reveal.reveal({ projectId, nodes: revealedNodes });
      const now = await deps.repository.now();
      await deps.repository.transitionEntries(locked.id, ["prepared"], {
        state: "organized",
      });
      const counts = await deps.repository.refreshCounts(locked.id);
      await deps.repository.update(locked.id, {
        state: "finishing",
        counts,
        roots: locked.roots.map((root) => ({
          ...root,
          created: !!root.id && tree.nodes.some((node) => node.id === root.id),
        })),
        revealedAt: now,
        lastActivityAt: now,
      });
      return now;
    });
    if (revealed.kind !== "committed") return 0;
    return finish(claim, { ...record, state: "finishing", revealedAt: revealed.value }, signal);
  }

  return {
    async runPass(signal: AbortSignal): Promise<number> {
      let total = 0;
      for (let pass = 0; pass < 100 && !signal.aborted; pass++) {
        const claim = await deps.queue.claim();
        if (!claim) break;
        let retryAfterMs: number | undefined;
        let beating: Promise<unknown> = Promise.resolve();
        const heartbeat = setInterval(() => {
          beating = deps.queue
            .heartbeat(claim)
            .catch((cause) =>
              deps.diagnostic(cause, { importId: claim.importId, token: claim.token }),
            );
        }, 30_000);
        heartbeat.unref();
        try {
          total += await organize(claim, signal);
        } catch (cause) {
          deps.diagnostic(cause, {
            importId: claim.importId,
            token: claim.token,
          });
          const attempts = await recordNoProgress(claim);
          if (attempts) retryAfterMs = retryDelayMs(attempts);
        } finally {
          clearInterval(heartbeat);
          await beating;
          await deps.queue.release(claim, retryAfterMs);
        }
      }
      return total;
    },
  };
}
