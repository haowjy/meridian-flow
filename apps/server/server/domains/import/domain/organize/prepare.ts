import { createHash } from "node:crypto";
import { ASSETS_ROOT, IMPORT_ADMISSION, importNodeId } from "@meridian/contracts";
import { numberedName } from "@meridian/contracts/protocol";
import {
  type ConvertedDocx,
  type ConvertedEpub,
  convertDocx,
  convertEpub,
  type EpubNode,
  type ExtractedImage,
  type ImagePreviewFailureReason,
  saveImagePreview,
} from "../../../file-intake/index.js";
import type { ObjectStorePort } from "../../../storage/index.js";
import type { ImportEntry, ImportEntryPatch } from "../../ports/import-repository.js";
import { classify } from "../classify.js";
import { derivedNodePath } from "../plan.js";
import { stagingKey } from "../staging-key.js";

export type PreparationPatch = { id: string; patch: ImportEntryPatch };
export type PreparationResult = {
  patches: PreparationPatch[];
  createdKeys: string[];
  reconverted: string[];
  derived: ImportEntry[];
};

const MAX_PREFIX_ATTEMPTS = 20;

async function storedKeys(objects: ObjectStorePort, importId: string): Promise<Set<string>> {
  const keys = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await objects.list(`imports/${importId}/`, { cursor, limit: 500 });
    if (!page.ok) throw new Error(`Could not list import objects: ${page.error.message}`);
    for (const { key } of page.value.keys) keys.add(key);
    cursor = page.value.cursor;
  } while (cursor);
  return keys;
}

async function convertDocxWithAssetPrefix(
  bytes: Uint8Array,
  name: string,
  taken: ReadonlySet<string>,
): Promise<ConvertedDocx> {
  for (let attempt = 1; attempt <= MAX_PREFIX_ATTEMPTS; attempt++) {
    const stem = numberedName(name, attempt, "folder");
    const document = await convertDocx(bytes, {
      imageFolder: `/${ASSETS_ROOT}`,
      imagePrefix: `${stem}-`,
    });
    if (!document.images.some((image) => taken.has(`${ASSETS_ROOT}/${image.name}`)))
      return document;
  }
  throw new Error("No free asset prefix for the document's images");
}

async function convertEpubWithAssetPrefix(
  bytes: Uint8Array,
  name: string,
  taken: ReadonlySet<string>,
): Promise<ConvertedEpub> {
  for (let attempt = 1; attempt <= MAX_PREFIX_ATTEMPTS; attempt++) {
    const stem = numberedName(name, attempt, "folder");
    const book = await convertEpub(bytes, {
      imageFolder: `/${ASSETS_ROOT}`,
      imagePrefix: `${stem}-`,
      fallbackTitle: name,
    });
    if (!book.images.some((image) => taken.has(`${ASSETS_ROOT}/${image.name}`))) return book;
  }
  throw new Error("No free asset prefix for the EPUB's images");
}

function countEpubNodes(nodes: readonly EpubNode[]): number {
  let count = 0;
  for (const node of nodes) {
    count += 1;
    if (node.kind === "folder") count += countEpubNodes(node.children);
  }
  return count;
}

export async function prepareImportEntries(
  deps: {
    objects: ObjectStorePort;
    previewFailed(reason: ImagePreviewFailureReason): void;
  },
  input: {
    importId: string;
    projectId: string;
    entries: readonly ImportEntry[];
    hasActiveWork?: boolean;
  },
): Promise<PreparationResult> {
  const patches: PreparationPatch[] = [];
  const createdKeys: string[] = [];
  const reconverted: string[] = [];
  const derived: ImportEntry[] = [];
  const stored = await storedKeys(deps.objects, input.importId);
  const byId = new Map(input.entries.map((entry) => [entry.id, entry]));
  const derivedCount = new Map<string, number>();
  const taken = new Set<string>();
  let ordinal = 0;
  let entryId = 1;
  for (const entry of input.entries) {
    ordinal = Math.max(ordinal, entry.ordinal + 1);
    entryId = Math.max(entryId, (entry.entryId ?? 0) + 1);
    taken.add(entry.selection.path);
    const parent = entry.selection.derivedFrom;
    if (parent) derivedCount.set(parent, (derivedCount.get(parent) ?? 0) + 1);
  }
  let total = input.entries.length;

  const lostDerivedOf = new Set<string>();
  for (const entry of input.entries) {
    const parentId = entry.selection.derivedFrom;
    if (!parentId || entry.kind !== "file" || entry.state !== "received" || !entry.receipt)
      continue;
    if (stored.has(entry.receipt.objectKey)) continue;
    if (byId.get(parentId)?.state === "received") lostDerivedOf.add(parentId);
    else {
      patches.push({ id: entry.id, patch: { state: "failed", reason: "upload_lost" } });
      patches.push({ id: parentId, patch: { reason: "upload_lost" } });
    }
  }

  const storeDerivedImages = async (
    parentEntry: Extract<ImportEntry, { kind: "file" }>,
    images: readonly ExtractedImage[],
  ) => {
    for (const image of images) {
      const path = `${ASSETS_ROOT}/${image.name}`;
      taken.add(path);
      const { facts } = await classify(image.name, image.bytes);
      const id = entryId++;
      const key = stagingKey(input.importId, id);
      const put = await deps.objects.put(key, image.bytes, facts.mimeType);
      if (!put.ok) throw new Error(`Could not store extracted import image ${key}`);
      createdKeys.push(key);
      let unreadable = false;
      const preview = await saveImagePreview({
        objectStore: deps.objects,
        storageUrl: put.value.storageUrl,
        bytes: image.bytes,
        onFailure: (reason) => {
          if (reason === "decode_failed") unreadable = true;
          deps.previewFailed(reason);
        },
      });
      derived.push({
        id: importNodeId({
          projectId: input.projectId,
          importId: input.importId,
          rootId: parentEntry.selection.rootId,
          kind: "derived",
          path: derivedNodePath(parentEntry.id, path),
        }),
        importId: input.importId,
        ordinal: ordinal++,
        kind: "file",
        entryId: id,
        selection: {
          rootId: parentEntry.selection.rootId,
          path,
          size: image.bytes.byteLength,
          modifiedAt: parentEntry.selection.modifiedAt,
          derivedFrom: parentEntry.id,
          derivedRole: "asset",
        },
        receipt: {
          objectKey: key,
          storageUrl: put.value.storageUrl,
          receivedSize: image.bytes.byteLength,
          sha256: createHash("sha256").update(image.bytes).digest("hex"),
          hasPreview: preview.hasPreview,
          ...(preview.dimensions ? { imageDimensions: preview.dimensions } : {}),
          ...(preview.previewDimensions ? { previewDimensions: preview.previewDimensions } : {}),
          facts,
          aliases: [],
        },
        state: "received",
        reason: unreadable ? "file_unreadable" : null,
        changedAfterUpload: false,
        convertedKey: null,
      });
    }
  };

  for (const entry of input.entries) {
    if (entry.kind !== "file" || !entry.receipt || entry.state !== "received") continue;
    if (entry.selection.derivedFrom) continue;
    if (!stored.has(entry.receipt.objectKey)) {
      patches.push({ id: entry.id, patch: { state: "failed", reason: "upload_lost" } });
      continue;
    }

    if (entry.receipt.facts.kind === "docx") {
      const converted = entry.convertedKey
        ? stored.has(entry.convertedKey)
        : entry.reason === "kept_as_file";
      if (converted && !lostDerivedOf.has(entry.id)) continue;

      reconverted.push(entry.id);
      const previous = derivedCount.get(entry.id) ?? 0;
      for (const item of input.entries)
        if (item.selection.derivedFrom === entry.id) taken.delete(item.selection.path);
      const original = await deps.objects.get(entry.receipt.objectKey);
      if (!original.ok) throw new Error(`Could not read import object ${entry.receipt.objectKey}`);
      let document: ConvertedDocx;
      try {
        document = await convertDocxWithAssetPrefix(
          original.value.bytes,
          entry.receipt.facts.name,
          taken,
        );
        if (total - previous + document.images.length > IMPORT_ADMISSION.files)
          throw new Error("Too many embedded images for this import");
      } catch {
        total -= previous;
        patches.push({ id: entry.id, patch: { convertedKey: null, reason: "kept_as_file" } });
        continue;
      }
      total += document.images.length - previous;
      await storeDerivedImages(entry, document.images);
      const useOriginal = document.hasTrackedChanges && Boolean(input.hasActiveWork);
      const body = useOriginal ? document.markdownOriginal : document.markdownAccepted;
      const reason =
        document.hasTrackedChanges && !input.hasActiveWork
          ? ("tracked_changes_accepted" as const)
          : entry.reason === "kept_as_file" || entry.reason === "tracked_changes_accepted"
            ? null
            : entry.reason;
      const key = stagingKey(input.importId, entry.entryId);
      const markdown = await deps.objects.put(key, Buffer.from(body), "text/markdown");
      if (!markdown.ok) throw new Error(`Could not store converted import object ${key}`);
      createdKeys.push(key);
      patches.push({ id: entry.id, patch: { convertedKey: key, reason } });
      continue;
    }

    if (entry.receipt.facts.kind === "epub") {
      const hasDerivedChapters = input.entries.some(
        (item) =>
          item.selection.derivedFrom === entry.id && item.selection.derivedRole === "epub_chapter",
      );
      const converted = hasDerivedChapters || entry.reason === "kept_as_file";
      if (converted && !lostDerivedOf.has(entry.id)) continue;

      reconverted.push(entry.id);
      const previous = derivedCount.get(entry.id) ?? 0;
      for (const item of input.entries)
        if (item.selection.derivedFrom === entry.id) taken.delete(item.selection.path);
      const original = await deps.objects.get(entry.receipt.objectKey);
      if (!original.ok) throw new Error(`Could not read import object ${entry.receipt.objectKey}`);
      const stem =
        entry.selection.path
          .split("/")
          .at(-1)
          ?.replace(/\.epub$/i, "") || entry.receipt.facts.name;
      let book: ConvertedEpub;
      let derivedTotal: number;
      try {
        book = await convertEpubWithAssetPrefix(original.value.bytes, stem, taken);
        derivedTotal = countEpubNodes(book.nodes) + book.images.length;
        if (total - previous + derivedTotal > IMPORT_ADMISSION.files)
          throw new Error("Too many chapters or embedded images for this import");
      } catch {
        total -= previous;
        patches.push({ id: entry.id, patch: { convertedKey: null, reason: "kept_as_file" } });
        continue;
      }
      total += derivedTotal - previous;
      await storeDerivedImages(entry, book.images);

      const emitNodes = async (
        nodes: readonly EpubNode[],
        parentId: string,
        parentPath: string,
      ) => {
        for (const [order, node] of nodes.entries()) {
          const structuralPath = parentPath ? `${parentPath}/${order}` : `${order}`;
          const nodeId = importNodeId({
            projectId: input.projectId,
            importId: input.importId,
            rootId: entry.selection.rootId,
            kind: "derived",
            path: derivedNodePath(entry.id, structuralPath),
          });
          if (node.kind === "folder") {
            derived.push({
              id: nodeId,
              importId: input.importId,
              ordinal: ordinal++,
              kind: "folder",
              entryId: null,
              selection: {
                rootId: entry.selection.rootId,
                path: structuralPath,
                size: 0,
                modifiedAt: entry.selection.modifiedAt,
                derivedFrom: entry.id,
                derivedRole: "epub_folder",
                derivedParentId: parentId,
                derivedOrder: order,
                derivedName: node.title,
              },
              receipt: null,
              state: "received",
              reason: null,
              changedAfterUpload: false,
              convertedKey: null,
            });
            await emitNodes(node.children, nodeId, structuralPath);
          } else {
            const id = entryId++;
            const key = stagingKey(input.importId, id);
            const bytes = Buffer.from(node.markdown, "utf8");
            const put = await deps.objects.put(key, bytes, "text/markdown");
            if (!put.ok) throw new Error(`Could not store converted EPUB chapter ${key}`);
            createdKeys.push(key);
            derived.push({
              id: nodeId,
              importId: input.importId,
              ordinal: ordinal++,
              kind: "file",
              entryId: id,
              selection: {
                rootId: entry.selection.rootId,
                path: structuralPath,
                size: bytes.byteLength,
                modifiedAt: entry.selection.modifiedAt,
                derivedFrom: entry.id,
                derivedRole: "epub_chapter",
                derivedParentId: parentId,
                derivedOrder: order,
              },
              receipt: {
                objectKey: key,
                storageUrl: put.value.storageUrl,
                receivedSize: bytes.byteLength,
                sha256: createHash("sha256").update(bytes).digest("hex"),
                hasPreview: false,
                facts: {
                  kind: "note",
                  filetype: "markdown",
                  mimeType: "text/markdown",
                  name: node.title,
                  extension: "",
                },
                aliases: [],
              },
              state: "received",
              reason: null,
              changedAfterUpload: false,
              convertedKey: null,
            });
          }
        }
      };

      await emitNodes(book.nodes, entry.id, "");
      const bookTitle = book.title ?? stem;
      const reason = entry.reason === "kept_as_file" ? null : entry.reason;
      patches.push({
        id: entry.id,
        patch: {
          reason,
          receipt: {
            ...entry.receipt,
            facts: { ...entry.receipt.facts, name: bookTitle },
          },
        },
      });
    }
  }
  return { patches, createdKeys, reconverted, derived };
}
