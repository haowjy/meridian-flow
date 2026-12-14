import { createHash } from "node:crypto";
import { destinationFreeBytes } from "@meridian/agent-edit";
import { countWords } from "@meridian/agent-edit/diff";
import type { AgentEditCodecFactory } from "@meridian/agent-edit/integration";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { JsonValue } from "@meridian/contracts/threads";
import { encodeRoomVersion } from "@meridian/document-model";
import { type PMNode, verbatimCodec } from "@meridian/markup";
import { frontmatterProperties } from "@meridian/markup/frontmatter";
import { firstBodyParagraphLinkIndex, walkLinkOccurrences } from "@meridian/markup/links";
import type { StoredLinkOccurrence } from "@meridian/markup/stored-links";
import { createKeyedCoalescer } from "../../../shared/keyed-coalescer.js";
import { type DocumentLinkRow, deriveDocumentLinkRows } from "./document-link-rows.js";
import { grepBlocksOf } from "./grep-blocks.js";
import type {
  DerivedBlock,
  DocumentDerivationCut,
  DocumentDerivationOutputs,
  DocumentDerivationResult,
  DocumentDerivationService,
  DocumentDerivationStore,
} from "./ports/document-derivations.js";

export type ReadCut = (cut: DocumentDerivationCut) => Promise<CutRead>;

export type CutRead = {
  blocks: DerivedBlock[];
  wordCount: number;
  properties: Record<string, JsonValue> | null;
  links: StoredLinkOccurrence[];
  firstLinkIndex?: number;
  bytes: number;
};

const DERIVE_BATCH_SIZE = 64;

export function createDocumentDerivationService(input: {
  store: DocumentDerivationStore;
  readCut: ReadCut;
  outsideTransaction<T>(operation: () => T): T;
  deferred(documentId: DocumentId): void;
  failed(documentId: DocumentId, cause: unknown): void;
  onMore?: () => void;
}): DocumentDerivationService {
  let sweepCursor: DocumentId | undefined;
  let aheadCursor: string | undefined;

  const scheduled = createKeyedCoalescer<DocumentId>({
    debounceMs: 2000,
    maxMs: 10000,
    outsideTransaction: input.outsideTransaction,
    run: async (documentId) => {
      if ((await input.store.stale({ only: documentId, limit: 1 })).length)
        await derive(documentId);
    },
    onError: input.failed,
  });

  const derive = async (documentId: DocumentId, at?: Date) => {
    const result = await deriveDocument(input, documentId, at);
    if (result.status === "derived") scheduled.cancel(documentId);
    else if (result.status === "deferred") input.deferred(documentId);
    return result;
  };

  async function deriveBatch(documentIds: readonly DocumentId[], at = new Date()): Promise<void> {
    const unique = [...new Set(documentIds)];
    for (const id of unique) scheduled.cancel(id);
    for (let offset = 0; offset < unique.length; offset += DERIVE_BATCH_SIZE) {
      const slice = unique.slice(offset, offset + DERIVE_BATCH_SIZE);
      let cuts: DocumentDerivationCut[];
      try {
        const captured = await input.store.captureBatch(slice);
        for (const { documentId, cause } of captured.failed) input.failed(documentId, cause);
        cuts = captured.cuts;
      } catch (cause) {
        for (const id of slice) input.failed(id, cause);
        continue;
      }
      const prepared: { cut: DocumentDerivationCut; outputs: DocumentDerivationOutputs }[] = [];
      try {
        for (const cut of cuts) {
          try {
            const outputs = await deriveDocumentOutputs(cut, input.readCut);
            prepared.push({ cut, outputs });
          } catch (cause) {
            input.failed(cut.documentId, cause);
          }
        }
      } finally {
        for (const cut of cuts) cut.doc.docs.free();
      }
      if (prepared.length === 0) continue;
      let certified: boolean[];
      try {
        certified = await input.store.certifyBatch(prepared, at);
      } catch (cause) {
        for (const { cut } of prepared) input.failed(cut.documentId, cause);
        continue;
      }
      for (let i = 0; i < prepared.length; i++) {
        const entry = prepared[i] as (typeof prepared)[number];
        if (certified[i]) {
          scheduled.cancel(entry.cut.documentId);
          if (hasAheads(entry.cut, entry.outputs))
            await input.store.registerAheads(entry.cut.documentId);
        } else {
          input.deferred(entry.cut.documentId);
        }
      }
    }
  }

  return {
    derive,
    deriveBatch,
    schedule: scheduled.schedule,
    sweep() {
      return input.outsideTransaction(async () => {
        const ids = await input.store.stale({ after: sweepCursor, limit: 100 });
        sweepCursor = ids.length === 100 ? ids.at(-1) : undefined;
        await deriveBatch(ids);
        aheadCursor = (await input.store.recoverAheads(aheadCursor)).next ?? undefined;
        if (sweepCursor !== undefined || aheadCursor !== undefined) input.onMore?.();
        return ids.length;
      });
    },
    async stop() {
      await scheduled.stop();
    },
  };
}

function hasAheads(cut: DocumentDerivationCut, outputs: DocumentDerivationOutputs): boolean {
  return cut.holderUri !== null && outputs.links.some((row) => row.aheadId && row.address);
}

async function deriveDocument(
  input: { store: DocumentDerivationStore; readCut: ReadCut },
  documentId: DocumentId,
  at = new Date(),
): Promise<DocumentDerivationResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const cut = await input.store.capture(documentId);
    if (!cut) return { status: "missing" };
    try {
      const version = encodeRoomVersion(cut.doc.docs.version());
      const outputs = await deriveDocumentOutputs(cut, input.readCut);
      if (await input.store.certify(cut, outputs, at)) {
        if (hasAheads(cut, outputs)) await input.store.registerAheads(documentId);
        return { status: "derived", version };
      }
    } finally {
      cut.doc.docs.free();
    }
  }
  return { status: "deferred" };
}

async function deriveDocumentOutputs(
  cut: DocumentDerivationCut,
  readCut: ReadCut,
): Promise<DocumentDerivationOutputs> {
  const read = await readCut(cut);
  const { blocks } = read;
  const links = deriveDocumentLinkRows({
    occurrences: read.links,
    holderUri: cut.holderUri,
    firstLinkIndex: read.firstLinkIndex,
  });
  return {
    blocks,
    wordCount: read.wordCount,
    properties: read.properties,
    documentBytes: read.bytes,
    documentHash: documentHash(blocks, links),
    links,
  };
}

export function createCutReader(deps: { codec(): AgentEditCodecFactory }): ReadCut {
  return async ({ doc }) => {
    const verbatim = doc.codeFiletype !== null;
    const { markup } = deps.codec();
    const read = grepBlocksOf(doc.project(), markup, verbatim);
    const nodes = read.map(({ block }) => block.node);
    const shown =
      doc.codeFiletype === null ? markup : verbatimCodec(markup, doc.schema, doc.codeFiletype);
    const occurrences = walkLinkOccurrences(nodes);
    return {
      wordCount: read.reduce(
        (sum, { block, text }) => sum + (verbatim ? countWords(text) : proseWordCount(block.node)),
        0,
      ),
      properties: frontmatterProperties(nodes[0]),
      bytes: destinationFreeBytes(shown, nodes),
      blocks: read.map(({ block, destinationFree, text }) => ({
        id: block.key,
        text,
        contentHash: sha256(destinationFree),
      })),
      links: occurrences.map(({ kind, attrs }) => ({
        kind,
        ref: attrs.ref,
        href: attrs.href,
      })),
      firstLinkIndex: firstBodyParagraphLinkIndex(nodes, occurrences),
    };
  };
}

function proseWordCount(node: PMNode): number {
  if (node.type.name === "frontmatter" || node.type.name === "comment_block") return 0;
  if (node.isTextblock) {
    let text = "";
    node.forEach((child) => {
      if (child.isText && child.marks.some((mark) => mark.type.name === "inline_comment")) return;
      if (child.isText) text += child.text ?? "";
      else if (child.type.name === "hard_break") text += "\n";
      else if (child.isLeaf) text += child.type.spec.leafText?.(child) ?? "";
    });
    return countWords(text);
  }
  let total = 0;
  node.forEach((child) => {
    total += proseWordCount(child);
  });
  return total;
}

function sha256(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

export function documentHash(
  blocks: readonly { contentHash: Buffer }[],
  links: readonly DocumentLinkRow[],
): Buffer {
  const hash = createHash("sha256");
  for (const block of blocks) hash.update(block.contentHash);
  hash.update(Uint8Array.of(0));
  const facts = links.map((row) =>
    JSON.stringify([row.linkKey, row.address, row.occurrences, row.first]),
  );
  hash.update(facts.sort().join("\n"), "utf8");
  return hash.digest();
}
