import { contentMerge } from "@meridian/agent-edit/content-merge";
import {
  createAgentEditCodecFactory,
  cutRevision,
  LoroDocument,
  overwriteWithAssigned,
  rebuildOccurrences,
} from "@meridian/agent-edit/integration";
import type { LinkView } from "@meridian/contracts";
import {
  classifyFiletype,
  type DocumentRoom,
  loroRoomName,
  type TrackedSchemaType,
} from "@meridian/contracts/protocol";
import type { DocumentId, ThreadId } from "@meridian/contracts/runtime";
import {
  COMMENT_STYLE_PREFIX,
  encodeEnvelope,
  encodeRoomVersion,
  freshServerPeerId,
  RoomDocs,
  type ShapeBlock,
  type WriteOptions,
} from "@meridian/document-model";
import type { DocumentRooms, RoomOrigin } from "@meridian/document-model/rooms";
import { shapeSchemaOf, writeCodeBlock } from "@meridian/loro-prosemirror";
import type { DocumentLinkScope, MarkupCodec, PMNode } from "@meridian/markup";
import { type PassageQuote, passageQuote } from "@meridian/markup/comments";
import { firstBodyParagraphLink, walkLinkOccurrences } from "@meridian/markup/links";
import { isEmptyDocument } from "@meridian/prosemirror-schema";
import type { Schema } from "prosemirror-model";
import { serializePackageMarkdown } from "../../../shared/package-markdown.js";
import { Err, Ok, type Result } from "../../../shared/result.js";
import type {
  DocumentOverwriteOrigin,
  DocumentSeedOrigin,
  DocumentWriteOrigin,
  SyncError,
  UpdateOrigin,
} from "../contracts.js";
import { mergeCodeText } from "./code-merge.js";
import type { BindMarkdownInput, BoundWrite } from "./link-binding.js";
import {
  type DocumentLinkScopes,
  type HolderLinkScope,
  LIVE_VIEW,
} from "./ports/document-link-scope.js";

type RuntimeOrigin = UpdateOrigin | DocumentWriteOrigin;

type MarkdownWriteHook = (event: { documentId: DocumentId; threadId?: ThreadId }) => Promise<void>;

type MarkdownDocumentEngineDeps<Tx> = {
  schema: Schema;
  codec: MarkupCodec;
  exportCodec: MarkupCodec;
  links: DocumentLinkScopes;
  rooms: DocumentRooms<Tx>;
  roomFor(documentId: DocumentId, view: LinkView): Promise<DocumentRoom>;
  bindMarkdown(input: BindMarkdownInput, previous: readonly PMNode[]): Promise<BoundWrite>;
  transaction<T>(
    label: string,
    documentIds: DocumentId | readonly DocumentId[],
    work: (tx: Tx) => Promise<T>,
  ): Promise<T>;
  afterWrite?: MarkdownWriteHook;
  resolveFiletype?(documentId: DocumentId): Promise<string | null>;
};

type RoomEditInput = {
  documentId: DocumentId;
  origin: RuntimeOrigin;
  threadId?: ThreadId;
  view?: LinkView;
};

type DocumentChange = (doc: LoroDocument) => Promise<Result<void, SyncError>>;

export type MarkdownDocumentEngine = {
  /**
   * A copy of `room` as agent-edit's model reads it, for `read` to use and drop: it is freed when
   * `read` settles, so nothing may keep it.
   */
  readRoom<T>(room: DocumentRoom, read: (doc: LoroDocument) => Promise<T>): Promise<T>;
  readRooms<T>(
    items: readonly { room: DocumentRoom; filetype?: string | null }[],
    read: (docs: ReadonlyMap<string, LoroDocument>) => Promise<T>,
  ): Promise<T>;
  editMarkdownRoom<T>(input: RoomEditInput, edit: (doc: LoroDocument) => Promise<T>): Promise<T>;
  serializeVersionedDocument(
    documentId: DocumentId,
    doc: LoroDocument,
    view: LinkView,
  ): Promise<{ content: string; revision: string }>;
  readVersionedMarkdown(
    documentId: string,
  ): Promise<Result<{ content: string; revision: string }, SyncError>>;
  readForExport(
    documentId: string,
    scope: DocumentLinkScope | ((links: HolderLinkScope) => DocumentLinkScope),
    options?: { stripComments?: boolean },
  ): Promise<
    Result<
      {
        markdown: string;
        version: Uint8Array;
        /** Each comment mark's first range, as a stored quote. */
        commentQuotes: ReadonlyMap<string, PassageQuote>;
        /** The ref of the first link in the first body paragraph: a comment file's chapter link. */
        chapterRef: string | null;
      },
      SyncError
    >
  >;
  readAsMarkdown(documentId: string): Promise<Result<string, SyncError>>;
  readLiveBlocks(
    documentId: string,
  ): Promise<
    Result<{ isCode: boolean; blocks: readonly { body: string; gap: string }[] }, SyncError>
  >;
  readWrittenText(documentId: DocumentId): Promise<string>;
  seedFromMarkdown(
    documentId: string,
    content: BoundWrite,
    origin: DocumentSeedOrigin,
  ): Promise<Result<void, SyncError>>;
  encodeSeed(content: BoundWrite, origin: DocumentSeedOrigin): Uint8Array;
  /**
   * Installs the first states of documents the caller's transaction just created, from
   * `encodeSeed` (null for a document with no text, which needs no row). Rooms hear of it after
   * commit. It derives nothing: the caller refreshes the projections once its transaction commits.
   */
  installSeeds(
    seeds: readonly { documentId: DocumentId; state: Uint8Array | null }[],
  ): Promise<void>;
  writeDocument(input: {
    documentId: DocumentId;
    markdown: string;
    origin: DocumentOverwriteOrigin;
    threadId?: ThreadId;
    view?: LinkView;
  }): Promise<{ markdown: string }>;
  writeCreatedContent(input: {
    documentId: DocumentId;
    content: BoundWrite;
    origin: RuntimeOrigin;
    view: LinkView;
  }): Promise<void>;
  mergeWrittenText(input: {
    documentId: DocumentId;
    base: string;
    target: string;
    origin: DocumentWriteOrigin;
  }): Promise<
    Result<{ before: string; text: string; clashes: number; changed: boolean }, SyncError>
  >;
};

export function createMarkdownDocumentEngine<Tx>(
  deps: MarkdownDocumentEngineDeps<Tx>,
): MarkdownDocumentEngine {
  const agentEditCodecs = createAgentEditCodecFactory(deps.codec);
  const shape = shapeSchemaOf(deps.schema);
  const liveRoom = (documentId: string): DocumentRoom => ({
    kind: "live",
    documentId: documentId as DocumentId,
  });

  async function documentFormat(
    documentId: DocumentId,
  ): Promise<Result<{ schemaType: TrackedSchemaType; filetype: string | null }, SyncError>> {
    const filetype = (await deps.resolveFiletype?.(documentId)) ?? null;
    const classification = classifyFiletype(filetype);
    if (classification.kind === "tracked")
      return Ok({ filetype, schemaType: classification.schemaType });
    if (classification.kind === "unknown") return Ok({ filetype, schemaType: "document" });
    return Err({
      code: "corrupt_state",
      documentId,
      message: `Tracked document has registered ${classification.kind} filetype: ${filetype}`,
    });
  }

  const blocksOf = (doc: LoroDocument): PMNode[] => doc.project().map((block) => block.node);

  function serializeForSchema(
    blocks: readonly PMNode[],
    schemaType: TrackedSchemaType,
    links: DocumentLinkScope,
    codec: MarkupCodec = deps.codec,
  ): string {
    if (isEmptyDocument(blocks)) return "";
    if (schemaType === "code") return blocks[0]?.textContent ?? "";
    return codec.serialize([...blocks], links);
  }

  function writtenText(doc: LoroDocument): string {
    const blocks = blocksOf(doc);
    return doc.codeFiletype === null
      ? serializePackageMarkdown(blocks)
      : (blocks[0]?.textContent ?? "");
  }

  async function spelling(
    documentId: DocumentId,
    blocks: readonly PMNode[],
    view: LinkView = LIVE_VIEW,
    stored: readonly PMNode[] = [],
  ): Promise<HolderLinkScope> {
    await deps.links.prepare({
      holders: [{ documentId, view }],
      stored: [...blocks, ...stored],
    });
    return deps.links.holder({ documentId, view });
  }

  async function readRoom<T>(
    room: DocumentRoom,
    read: (doc: LoroDocument) => Promise<T>,
  ): Promise<T> {
    const format = await documentFormat(room.documentId);
    if (!format.ok) throwSyncError(format.error);
    const code = format.value.schemaType === "code" ? format.value.filetype : null;
    return readFormattedRoom(room, code, read);
  }

  async function readFormattedRoom<T>(
    room: DocumentRoom,
    code: string | null,
    read: (doc: LoroDocument) => Promise<T>,
  ): Promise<T> {
    const docs = await deps.rooms.read(room);
    try {
      return await read(new LoroDocument(docs, deps.schema, {}, code));
    } finally {
      docs.free();
    }
  }

  async function readRooms<T>(
    items: readonly { room: DocumentRoom; filetype?: string | null }[],
    read: (docs: ReadonlyMap<string, LoroDocument>) => Promise<T>,
  ): Promise<T> {
    if (items.length === 0) return read(new Map());
    const formats = await Promise.all(
      items.map(async (item) => {
        if (item.filetype !== undefined) {
          const classification = classifyFiletype(item.filetype);
          if (classification.kind === "tracked")
            return {
              room: item.room,
              code: classification.schemaType === "code" ? item.filetype : null,
            };
          if (classification.kind === "unknown") return { room: item.room, code: null };
          throwSyncError({
            code: "corrupt_state",
            documentId: item.room.documentId,
            message: `Tracked document has registered ${classification.kind} filetype: ${item.filetype}`,
          });
        }
        const format = await documentFormat(item.room.documentId);
        if (!format.ok) throwSyncError(format.error);
        return {
          room: item.room,
          code: format.value.schemaType === "code" ? format.value.filetype : null,
        };
      }),
    );
    const loaded = await deps.rooms.readMany(formats.map(({ room }) => room));
    try {
      const wrapped = new Map<string, LoroDocument>();
      for (const { room, code } of formats) {
        const name = loroRoomName(room);
        const roomDocs = loaded.get(name);
        if (roomDocs) wrapped.set(name, new LoroDocument(roomDocs, deps.schema, {}, code));
      }
      return await read(wrapped);
    } finally {
      for (const roomDocs of loaded.values()) roomDocs.free();
    }
  }

  async function versionedRead(documentId: DocumentId, doc: LoroDocument, view: LinkView) {
    const blocks = blocksOf(doc);
    const links = await spelling(documentId, blocks, view);
    return {
      content: serializeForSchema(blocks, doc.codeFiletype === null ? "document" : "code", links),
      revision: cutRevision({ version: encodeRoomVersion(doc.docs.shownVersion()), blocks }, links),
    };
  }

  function checkBound(
    documentId: DocumentId,
    content: BoundWrite,
    format: { schemaType: TrackedSchemaType },
  ): Result<BoundWrite, SyncError> {
    assertHolder(documentId, content);
    if (content.schemaType !== format.schemaType) {
      return Err({
        code: "corrupt_state",
        documentId,
        message: `Content bound as ${content.schemaType} for a ${format.schemaType} document`,
      });
    }
    return Ok(content);
  }

  async function overwrite(
    documentId: DocumentId,
    doc: LoroDocument,
    content: Pick<BoundWrite, "blocks" | "markdown" | "schemaType">,
    view: LinkView = LIVE_VIEW,
  ): Promise<Result<void, SyncError>> {
    if (content.schemaType === "code") {
      doc.overwriteCodeText(content.markdown);
      return Ok(undefined);
    }
    const current = blocksOf(doc);
    const links = await spelling(documentId, current, view, content.blocks);
    const written = overwriteWithAssigned({
      doc,
      codec: agentEditCodecs.forScope(links),
      documentId,
      content: content.markdown,
      blocks: content.blocks,
    });
    if (!written.ok) {
      return Err({
        code: "corrupt_state",
        documentId,
        message: `${written.code}: ${written.message}`,
      });
    }
    return Ok(undefined);
  }

  async function editRoom<T>(
    input: RoomEditInput,
    format: { schemaType: TrackedSchemaType; filetype: string | null },
    edit: (doc: LoroDocument, view: LinkView) => Promise<T>,
    write: WriteOptions = writeOptionsOf(input.origin),
  ): Promise<T> {
    const view = input.view ?? LIVE_VIEW;
    return deps.transaction("markdown.write", input.documentId, async (tx) => {
      const room =
        view.kind === "draft"
          ? await deps.roomFor(input.documentId, view)
          : liveRoom(input.documentId);
      const docs = await deps.rooms.read(room);
      try {
        const before = docs.version();
        const code = format.schemaType === "code" ? format.filetype : null;
        const doc = new LoroDocument(docs, deps.schema, write, code);
        const result = await edit(doc, view);
        const update = docs.exportSince(before);
        if (update.size > 0)
          await deps.rooms.commit(tx, room, encodeEnvelope(update), roomOriginOf(input.origin));
        return result;
      } finally {
        docs.free();
      }
    });
  }

  async function changeDocument(
    input: RoomEditInput,
    change: DocumentChange,
    format: { schemaType: TrackedSchemaType; filetype: string | null },
  ): Promise<Result<{ markdown: string }, SyncError>> {
    const result = await editRoom(input, format, async (doc, view) => {
      const changed = await change(doc);
      if (!changed.ok) return changed;
      const blocks = blocksOf(doc);
      const links = await spelling(input.documentId, blocks, view);
      return Ok({ markdown: serializeForSchema(blocks, format.schemaType, links) });
    });
    if (result.ok && input.view?.kind !== "draft")
      await deps.afterWrite?.({ documentId: input.documentId, threadId: input.threadId });
    return result;
  }

  async function readVersionedMarkdown(
    documentId: string,
  ): Promise<Result<{ content: string; revision: string }, SyncError>> {
    const id = documentId as DocumentId;
    const format = await documentFormat(id);
    if (!format.ok) return format;
    return Ok(
      await readFormattedRoom(
        liveRoom(id),
        format.value.schemaType === "code" ? format.value.filetype : null,
        (doc) => versionedRead(id, doc, LIVE_VIEW),
      ),
    );
  }

  function seedOf(content: BoundWrite, origin: DocumentSeedOrigin): Uint8Array {
    const docs = RoomDocs.create(shape, freshServerPeerId());
    try {
      const write = writeOptionsOf(origin);
      if (content.schemaType === "code") {
        writeCodeBlock(docs, content.markdown, content.blocks[0]?.attrs.language ?? null, write);
      } else if (content.blocks.length > 0) {
        new LoroDocument(docs, deps.schema, write).insertBlocks(null, {
          blocks: [...content.blocks],
        });
      }
      return encodeEnvelope(docs.snapshots());
    } finally {
      docs.free();
    }
  }

  return {
    readRoom,
    readRooms,

    async editMarkdownRoom(input, edit) {
      const format = await documentFormat(input.documentId);
      if (!format.ok) throwSyncError(format.error);
      return editRoom(input, format.value, edit);
    },

    serializeVersionedDocument: versionedRead,

    async readForExport(documentId, scope, options) {
      const id = documentId as DocumentId;
      const format = await documentFormat(id);
      if (!format.ok) return format;
      return Ok(
        await readFormattedRoom(
          liveRoom(id),
          format.value.schemaType === "code" ? format.value.filetype : null,
          async (doc) => {
            const rawBlocks = blocksOf(doc);
            const code = format.value.schemaType === "code";
            const blocks =
              !code && options?.stripComments
                ? stripCommentNodes(rawBlocks, doc.schema)
                : rawBlocks;
            const markdown =
              typeof scope === "function"
                ? serializeForSchema(
                    blocks,
                    format.value.schemaType,
                    scope(await spelling(id, blocks)),
                    deps.exportCodec,
                  )
                : serializeForSchema(blocks, format.value.schemaType, scope);
            return {
              markdown,
              version: encodeRoomVersion(doc.docs.shownVersion()),
              commentQuotes: code ? new Map() : extractFirstRangeCommentQuotes(doc.top()),
              chapterRef: code ? null : (firstBodyParagraphLink(rawBlocks)?.attrs.ref ?? null),
            };
          },
        ),
      );
    },

    async readAsMarkdown(documentId) {
      const read = await readVersionedMarkdown(documentId);
      return read.ok ? Ok(read.value.content) : read;
    },

    async readLiveBlocks(documentId) {
      const id = documentId as DocumentId;
      const format = await documentFormat(id);
      if (!format.ok) return format;
      const isCode = format.value.schemaType === "code";
      return Ok(
        await readFormattedRoom(
          liveRoom(id),
          isCode ? format.value.filetype : null,
          async (doc) => {
            const blocks = blocksOf(doc);
            if (isEmptyDocument(blocks)) return { isCode, blocks: [] };
            if (isCode) {
              return {
                isCode: true,
                blocks: [{ body: blocks[0]?.textContent ?? "", gap: "" }],
              };
            }
            const links = await spelling(id, blocks, LIVE_VIEW);
            return {
              isCode: false,
              blocks: deps.codec
                .serializeBlocks(blocks, links)
                .map(({ body, gap }) => ({ body, gap })),
            };
          },
        ),
      );
    },

    readWrittenText: (id) => readRoom(liveRoom(id), async (doc) => writtenText(doc)),

    readVersionedMarkdown,

    async seedFromMarkdown(documentId, content, origin) {
      const id = documentId as DocumentId;
      const format = await documentFormat(id);
      if (!format.ok) return format;
      const bound = checkBound(id, content, format.value);
      if (!bound.ok) return bound;
      const seeded = await deps.transaction("markdown.seed", id, async (tx) => {
        const room = liveRoom(id);
        const docs = await deps.rooms.read(room);
        const held = hasState(docs);
        docs.free();
        if (held) return false;
        await deps.rooms.seed(tx, room, seedOf(bound.value, origin));
        return true;
      });
      if (seeded) await deps.afterWrite?.({ documentId: id });
      return Ok(undefined);
    },

    encodeSeed: seedOf,

    async installSeeds(seeds) {
      const states = seeds.filter(
        (seed): seed is { documentId: DocumentId; state: Uint8Array } => seed.state !== null,
      );
      if (states.length === 0) return;
      await deps.transaction(
        "markdown.install_seeds",
        states.map(({ documentId }) => documentId),
        async (tx) => {
          for (const { documentId, state } of states)
            await deps.rooms.seed(tx, liveRoom(documentId), state);
        },
      );
    },

    async writeDocument(input) {
      const format = await documentFormat(input.documentId);
      if (!format.ok) throwSyncError(format.error);
      const view = input.view ?? LIVE_VIEW;
      const written = await changeDocument(
        input,
        async (doc) => {
          const content = await deps.bindMarkdown(
            { holder: { documentId: input.documentId }, markdown: input.markdown, view },
            blocksOf(doc),
          );
          return overwrite(input.documentId, doc, content, view);
        },
        format.value,
      );
      if (!written.ok) throwSyncError(written.error);
      return written.value;
    },

    async writeCreatedContent(input) {
      const format = await documentFormat(input.documentId);
      if (!format.ok) throwSyncError(format.error);
      const written = await changeDocument(
        input,
        (doc) => overwrite(input.documentId, doc, input.content, input.view),
        format.value,
      );
      if (!written.ok) throwSyncError(written.error);
    },

    async mergeWrittenText({ documentId, base, target, origin }) {
      const format = await documentFormat(documentId);
      if (!format.ok) return format;
      const result = await editRoom(
        { documentId, origin },
        format.value,
        async (doc) => {
          const before = writtenText(doc);
          if (base === target || before === target)
            return Ok({ before, text: before, clashes: 0, changed: false });
          let clashes: number;
          if (format.value.schemaType === "code") {
            const merged = mergeCodeText({ base, live: before, target });
            clashes = merged.clashes;
            if (merged.text !== before) doc.overwriteCodeText(merged.text);
          } else {
            const holder = { documentId };
            const current = blocksOf(doc);
            const baseBlocks = deps.codec.parse(base).blocks;
            const targetBlocks = deps.codec.parse(target).blocks;
            // A ref can settle without changing package text. Merge the written links, then
            // bind the result against the existing room so settled refs aren't edits or clashes.
            const occurrences = walkLinkOccurrences(current);
            const writtenBlocks = rebuildOccurrences(
              current,
              occurrences,
              occurrences.map(({ attrs }) => ({ ...attrs, ref: null })),
            );
            const merged = contentMerge(deps.schema, baseBlocks, targetBlocks, writtenBlocks);
            clashes = merged.conflicts.length;
            const markdown = serializePackageMarkdown(merged.blocks);
            if (markdown !== before) {
              const content = await deps.bindMarkdown(
                {
                  holder,
                  markdown,
                  keepWrittenDestinations: true,
                  parse: () => ({ blocks: merged.blocks }),
                },
                current,
              );
              const applied = await overwrite(documentId, doc, content);
              if (!applied.ok) return applied;
            }
          }
          const text = writtenText(doc);
          return Ok({ before, text, clashes, changed: before !== text });
        },
        { ...writeOptionsOf(origin), keepCaret: false },
      );
      if (result.ok && result.value.changed) await deps.afterWrite?.({ documentId });
      return result;
    },
  };
}

function hasState(docs: RoomDocs): boolean {
  return [...docs.owned()].some(([, doc]) => doc.oplogFrontiers().length > 0);
}

function writeOptionsOf(origin: RuntimeOrigin): WriteOptions {
  return origin.type === "agent" ? { by: { turn: origin.actorTurnId } } : {};
}

function roomOriginOf(origin: RuntimeOrigin): RoomOrigin {
  return origin.type === "agent" ? `server:turn:${origin.actorTurnId}` : `server:${origin.type}`;
}

function assertHolder(documentId: DocumentId, content: BoundWrite): void {
  const { holder } = content;
  if (holder.kind === "document" && holder.documentId !== documentId) {
    throw new Error(`Content bound for ${holder.documentId} cannot be applied to ${documentId}`);
  }
}

function syncErrorMessage(error: SyncError): string {
  switch (error.code) {
    case "not_found":
      return `Document not found: ${error.documentId}`;
    case "corrupt_state":
      return error.message;
  }
}

export class DocumentSyncError extends Error {
  constructor(readonly syncError: SyncError) {
    super(syncErrorMessage(syncError));
    this.name = "DocumentSyncError";
  }
}

function throwSyncError(error: SyncError): never {
  throw new DocumentSyncError(error);
}

function* textBlocksOf(
  blocks: readonly ShapeBlock[],
): Iterable<Extract<ShapeBlock, { kind: "text" }>> {
  for (const block of blocks) {
    if (block.kind === "container") yield* textBlocksOf(block.children);
    else yield block;
  }
}

function extractFirstRangeCommentQuotes(blocks: readonly ShapeBlock[]): Map<string, PassageQuote> {
  type Run = { blockId: string; from: number; to: number; text: string };
  const firstRuns = new Map<string, Run[]>();
  const closed = new Set<string>();
  const blockTexts = new Map<string, string>();
  for (const block of textBlocksOf(blocks)) {
    let offset = 0;
    let lineText = "";
    for (const item of block.inline) {
      const from = offset;
      const isRef = item.kind === "inline" && item.node === "reference";
      const text =
        item.kind === "text" ? item.text : isRef ? String(item.attrs.label ?? "") : "\uFFFC";
      offset += text.length;
      lineText += text;
      const present = new Set<string>();
      for (const [key, value] of Object.entries(item.marks)) {
        if (key.startsWith(COMMENT_STYLE_PREFIX) && value) {
          present.add(key.slice(COMMENT_STYLE_PREFIX.length));
        }
      }
      if (item.kind === "text" || isRef) {
        for (const id of firstRuns.keys()) {
          if (!closed.has(id) && !present.has(id)) closed.add(id);
        }
      }
      for (const id of present) {
        if (closed.has(id)) continue;
        const runs = firstRuns.get(id) ?? [];
        runs.push({ blockId: block.id, from, to: offset, text });
        firstRuns.set(id, runs);
      }
    }
    if (firstRuns.size > 0) blockTexts.set(block.id, lineText);
  }
  const quotes = new Map<string, PassageQuote>();
  for (const [id, runs] of firstRuns) {
    const passage = runs
      .map((run, i) =>
        i === 0 || runs[i - 1].blockId === run.blockId ? run.text : `\n\n${run.text}`,
      )
      .join("");
    if (!passage) continue;
    const first = runs[0];
    const last = runs[runs.length - 1];
    quotes.set(
      id,
      passageQuote(
        passage,
        { line: blockTexts.get(first.blockId) ?? "", from: first.from },
        { line: blockTexts.get(last.blockId) ?? "", to: last.to },
      ),
    );
  }
  return quotes;
}

export function stripCommentNodes(blocks: readonly PMNode[], schema: Schema): PMNode[] {
  const out = stripBlockList(blocks, schema);
  return out.length > 0 ? out : [schema.node("paragraph")];
}

function stripBlockList(blocks: readonly PMNode[], schema: Schema): PMNode[] {
  const out: PMNode[] = [];
  for (const block of blocks) {
    const stripped = stripNode(block, schema);
    if (stripped) out.push(stripped);
  }
  return out;
}

function stripNode(node: PMNode, schema: Schema): PMNode | null {
  if (node.type.name === "comment_block") return null;
  if (node.isAtom || node.isLeaf) return node;
  if (node.inlineContent) return stripInlineBlock(node, schema);

  const children: PMNode[] = [];
  let changed = false;
  node.forEach((child) => {
    const stripped = stripNode(child, schema);
    if (stripped !== child) changed = true;
    if (stripped) children.push(stripped);
  });
  if (!changed) return node;
  if (children.length === 0) {
    if (node.type.contentMatch.matchType(schema.nodes.paragraph)) {
      return node.type.create(node.attrs, [schema.node("paragraph")], node.marks);
    }
    return null;
  }
  return node.type.create(node.attrs, children, node.marks);
}

function stripInlineBlock(node: PMNode, schema: Schema): PMNode | null {
  const children: PMNode[] = [];
  let droppedAny = false;
  let justDropped = false;

  node.forEach((child) => {
    if (child.isText && child.marks.some((mark) => mark.type.name === "inline_comment")) {
      droppedAny = true;
      justDropped = true;
      return;
    }
    if (justDropped && child.isText && child.text?.startsWith(" ")) {
      const prev = children[children.length - 1];
      if (!prev || (prev.isText && prev.text?.endsWith(" "))) {
        const trimmed = child.text.slice(1);
        justDropped = false;
        if (trimmed.length > 0) children.push(schema.text(trimmed, child.marks));
        return;
      }
    }
    justDropped = false;
    children.push(child);
  });

  if (!droppedAny) return node;
  if (justDropped) {
    const last = children[children.length - 1];
    if (last?.isText && last.text?.endsWith(" ")) {
      const trimmed = last.text.slice(0, -1);
      if (trimmed.length > 0) children[children.length - 1] = schema.text(trimmed, last.marks);
      else children.pop();
    }
  }

  const onlyWhitespace = children.every((child) => child.isText && /^\s*$/.test(child.text ?? ""));
  if (children.length === 0 || onlyWhitespace) return null;
  return node.type.create(node.attrs, children, node.marks);
}
