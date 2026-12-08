import { createHash } from "node:crypto";
import { destinationFreeBytes } from "@meridian/agent-edit";
import { countWords } from "@meridian/agent-edit/diff";
import type { AgentEditCodecFactory } from "@meridian/agent-edit/integration";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { JsonValue } from "@meridian/contracts/threads";
import { encodeRoomVersion } from "@meridian/document-model";
import { verbatimCodec } from "@meridian/markup";
import { readFrontmatter } from "@meridian/markup/frontmatter";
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

export function createDocumentDerivationService(input: {
  store: DocumentDerivationStore;
  readCut: ReadCut;
  outsideTransaction<T>(operation: () => T): T;
  deferred(documentId: DocumentId): void;
  failed(documentId: DocumentId, cause: unknown): void;
}): DocumentDerivationService {
  let sweepCursor: DocumentId | undefined;
  let aheadCursor: string | undefined;

  const derive = async (documentId: DocumentId, at?: Date) => {
    const result = await deriveDocument(input, documentId, at);
    if (result.status === "deferred") input.deferred(documentId);
    return result;
  };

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

  async function recover(ids: DocumentId[]): Promise<void> {
    for (const id of ids) {
      try {
        await derive(id);
      } catch (cause) {
        input.failed(id, cause);
      }
    }
  }

  return {
    derive,
    schedule: scheduled.schedule,
    sweep() {
      return input.outsideTransaction(async () => {
        const ids = await input.store.stale({ after: sweepCursor, limit: 100 });
        sweepCursor = ids.length === 100 ? ids.at(-1) : undefined;
        await recover(ids);
        aheadCursor = (await input.store.recoverAheads(aheadCursor)).next ?? undefined;
        return ids.length;
      });
    },
    async stop() {
      await scheduled.stop();
    },
  };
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
        if (cut.holderUri !== null && outputs.links.some((row) => row.aheadId && row.address))
          await input.store.registerAheads(documentId);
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
    const first = nodes[0];
    const frontmatter =
      first?.type.name === "frontmatter" ? readFrontmatter(first.textContent) : null;
    const occurrences = walkLinkOccurrences(nodes);
    return {
      wordCount: read.reduce(
        (sum, { block, text }) =>
          sum + (block.node.type.name === "frontmatter" ? 0 : countWords(text)),
        0,
      ),
      properties: frontmatter?.readable ? frontmatter.properties : null,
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
