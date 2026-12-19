import { parseLinkRef } from "@meridian/contracts";
import { loroRoomName } from "@meridian/contracts/protocol";
import {
  canRestoreDraftBlock,
  decodeEnvelope,
  editSince,
  emptyParagraphOf,
  encodeEnvelope,
  encodeRoomVersion,
  freshServerPeerId,
  mergeParagraphOrigin,
  RoomDocs,
  readBlockOrigin,
  STRUCTURE_KEY,
  writeBlockOrigin,
  writeDocument,
} from "@meridian/document-model";
import { nodeOf, blocksOf as shapeBlocksOf, shapeSchemaOf } from "@meridian/loro-prosemirror";
import { type PMNode, verbatimCodec } from "@meridian/markup";
import { isEmptyDocument, withoutBlockIds } from "@meridian/prosemirror-schema";
import type { Schema } from "prosemirror-model";
import type { z } from "zod";
import { applyEdits } from "../apply/apply-edits.js";
import { snapshotProjected } from "../apply/echo.js";
import { resolveOverwrite } from "../apply/overwrite.js";
import type { ResolvedEdit } from "../apply/types.js";
import { type AgentEditCodecFactory, createAgentEditCodecFactory } from "../codec-adapter.js";
import type { Block } from "../codec-types.js";
import { contentMerge } from "../content-merge/merge.js";
import { observeCut } from "../document-observation.js";
import type { ShownBlock } from "../frontier.js";
import { observedDocument, planningFrontiers } from "../frontier.js";
import { createWriteLinkAssigner, type WriteLinkAssigner } from "../links/assign-refs.js";
import { cutRevision } from "../links/cut-revision.js";
import type { SpliceFallback } from "../links/find-splice.js";
import { renderedItems, shownEvidence } from "../links/shown.js";
import { LoroDocument } from "../model/loro-model.js";
import type { TextEnd } from "../model/types.js";
import type { DocumentEdits } from "../ports/document-edits.js";
import type { DocumentLinksPort } from "../ports/document-links.js";
import type { AgentEditRooms, AgentRoomRead } from "../ports/document-rooms.js";
import { isDocumentNotFoundError } from "../ports/document-rooms.js";
import { editHandle, type WriteOrdinals } from "../ports/write-ordinals.js";
import { spellingOnlyNotice } from "../resolver/find.js";
import {
  planWholeDocument,
  planWrites,
  type ResolveWriteFailure,
  type ResolveWriteParams,
  type WritePlan,
} from "../resolver/resolve.js";
import { renderRead, selectReadBlocks } from "../view/document-renderer.js";
import type { DocumentView } from "../view/document-view.js";
import { draftChangeLines } from "../view/draft-changes.js";
import { type CommandLinks, openCommandLinks } from "./command-links.js";
import { ReadCommandSchema, WriteCommandSchema } from "./command-schema.js";
import { captureDelta } from "./delta.js";
import type { InternalWriteResult } from "./internal-result.js";
import type { AgentEditCopy, AgentEditResultCommand } from "./model-result.js";
import { recordObservation } from "./observation.js";
import { renderReceipt, returnedWriteResult } from "./receipt.js";
import { formatUnchangedSuccess, status, toOutcome } from "./response-format.js";
import type {
  DocumentCommandName,
  MutationActor,
  ObservationFailedDetail,
  ReadCommand,
  UnexpectedWriteErrorDetail,
  WriteCommand,
  WriteContext,
  WriteOutcome,
} from "./types.js";
import { planCaret, settleCaret } from "./write-caret.js";
import {
  createAutoTurnIdNonce,
  errorResponse,
  fallbackCommandName,
  parseFileAddress,
  parseForCommand,
  readSuccess,
  writeError,
  writeSchemaError,
} from "./write-helpers.js";

export interface EditCoreOptions<C extends WriteContext = WriteContext> {
  rooms: AgentEditRooms;
  ordinals: WriteOrdinals;
  schema: Schema;
  codec: AgentEditCodecFactory;
  view: DocumentView;
  codeFiletype?(documentId: string): Promise<string | null>;
  links: DocumentLinksPort;
  documentEdits: DocumentEdits<C>;
  authorOfTurn(turnId: string): Promise<string | null>;
  onLinkSpliceFallback?: (event: { documentId: string; reason: SpliceFallback }) => void;
  onObservationFailed?: (event: ObservationFailedDetail) => void;
  onUnexpectedWriteError?: (event: UnexpectedWriteErrorDetail) => void;
  rethrowError?: (cause: unknown) => boolean;
}

export interface EditCore<C extends WriteContext = WriteContext> {
  read(command: ReadCommand, context: C): Promise<WriteOutcome>;
  write(command: WriteCommand, context: C): Promise<WriteOutcome>;
}

type Address = Extract<ReturnType<typeof parseFileAddress>, { ok: true }>;

export function createEditCore<C extends WriteContext = WriteContext>(
  options: EditCoreOptions<C>,
): EditCore<C> {
  const { schema, rooms, view } = options;
  const autoTurnIdNonce = createAutoTurnIdNonce();
  let autoTurnCounter = 0;

  const read: EditCore<C>["read"] = async (command, context) => {
    const parsed = ReadCommandSchema.safeParse(command);
    if (!parsed.success) return invalidCommand("read", parsed.error);
    return execute("read", parsed.data, context, (valid, address, threadId) =>
      valid.format === "edits"
        ? readEdits(valid, address, threadId, context)
        : readDocumentCommand(valid, address, context),
    );
  };

  const write: EditCore<C>["write"] = async (command, context) => {
    const parsed = WriteCommandSchema.safeParse(command);
    if (!parsed.success) return invalidCommand(fallbackCommandName(command), parsed.error);
    return execute(parsed.data.command, parsed.data, context, (valid, address, threadId) => {
      switch (valid.command) {
        case "create":
          return create(valid, address, threadId, context);
        case "edit":
          return mutate(valid, address, threadId, context);
        case "undo":
        case "revert":
          return inverse(valid, address, threadId, context);
      }
    });
  };

  return { read, write };

  function invalidCommand(commandName: AgentEditResultCommand, error: z.ZodError): WriteOutcome {
    return toOutcome(
      options.view.name,
      commandName,
      status("invalid_write", writeSchemaError(error)),
    );
  }

  async function execute<
    Command extends { path: string; documentId?: string; tool_use_id?: string },
  >(
    commandName: DocumentCommandName,
    command: Command,
    context: WriteContext,
    run: (command: Command, address: Address, threadId: string) => Promise<InternalWriteResult>,
  ): Promise<WriteOutcome> {
    const threadId = threadOf(context);
    let result: InternalWriteResult;
    try {
      const address = parseFileAddress(command);
      result = address.ok
        ? await run(command, address, threadId)
        : status("invalid_write", address.message);
    } catch (cause) {
      if (options.rethrowError?.(cause)) throw cause;
      if (!isDocumentNotFoundError(cause))
        options.onUnexpectedWriteError?.({
          cause,
          command: commandName,
          ...(command.documentId ? { documentId: command.documentId } : {}),
          threadId,
          ...(context.turnId ? { turnId: context.turnId } : {}),
        });
      result = writeError(cause);
    }
    return toOutcome(options.view.name, commandName, result, command.path);
  }

  function threadOf(context: WriteContext): string {
    const actor = context.actor;
    return (
      (actor?.kind === "agent" || actor?.kind === "human" ? actor.threadId : undefined) ??
      context.threadId ??
      "default-thread"
    );
  }

  async function withRoom(
    documentId: string,
    context: WriteContext,
    use: (read: AgentRoomRead, copy: LoroDocument) => Promise<InternalWriteResult>,
  ): Promise<InternalWriteResult> {
    const code = (await options.codeFiletype?.(documentId)) ?? null;
    const read = await rooms.readRoom(documentId, context);
    try {
      return await use(read, new LoroDocument(read.docs, schema, {}, code));
    } finally {
      read.docs.free();
    }
  }

  function codecFor(doc: LoroDocument): AgentEditCodecFactory {
    return doc.codeFiletype === null
      ? options.codec
      : createAgentEditCodecFactory(verbatimCodec(options.codec.markup, schema, doc.codeFiletype));
  }

  async function links(
    documentId: string,
    copy: LoroDocument,
    context: WriteContext,
    extra: {
      written?: readonly PMNode[];
      stored?: readonly PMNode[];
      shown?: Awaited<ReturnType<NonNullable<WriteContext["shownLinks"]>>>;
    } = {},
  ): Promise<CommandLinks> {
    return openCommandLinks(
      { links: options.links, codec: codecFor(copy) },
      {
        documentId,
        stored: [...blocksOf(copy), ...(extra.stored ?? [])],
        ...(extra.written ? { written: extra.written } : {}),
        ...(extra.shown ? { shown: extra.shown } : {}),
        context,
      },
    );
  }

  function blocksOf(copy: LoroDocument): PMNode[] {
    return copy.top().map((block) => nodeOf(schema, block));
  }

  function revision(copy: LoroDocument, scope: CommandLinks["scope"]): string {
    return cutRevision(
      { version: encodeRoomVersion(copy.docs.version()), blocks: blocksOf(copy) },
      scope,
    );
  }

  async function readDocumentCommand(
    command: ReadCommand,
    address: Address,
    context: WriteContext,
  ): Promise<InternalWriteResult> {
    return withRoom(address.documentId, context, async (room, copy) => {
      if (command.format === "changes") {
        const { label } = await observedDocument(context.frontiers?.recording, address.documentId);
        const commandLinks = await links(address.documentId, copy, context);
        const lines = room.docs.draft
          ? draftChangeLines(room.docs, schema, commandLinks.codec, view, label?.blockIds ?? [])
          : null;
        return withEvidence(commandLinks, room, copy, address.documentId, context, {
          status: "success",
          model: {
            message: !lines
              ? "No changes: this chat writes to live."
              : lines.length
                ? lines.join("\n")
                : "No changes: this chat's draft of the document reads as live.",
            read: { format: "changes" },
          },
        });
      }
      if (context.hostRead === "text") return readText(room, copy, address.documentId, context);
      const labelIds =
        command.in !== undefined || command.around !== undefined
          ? (await observedDocument(context.frontiers?.planning, address.documentId)).label
              ?.blockIds
          : undefined;
      const selection = selectReadBlocks(view, copy, command, address, labelIds);
      if (!selection.ok)
        return errorResponse(
          selection.code,
          selection.message,
          address.filePath,
          selection.documentBlocks,
        );
      if (context.hostRead === "nodes")
        return { status: "success", nodes: selection.selected.map((block) => block.node) };
      const commandLinks = await links(address.documentId, copy, context);
      const rendered = renderRead(
        view,
        selection,
        commandLinks.codec,
        command.format === "outline" ? "outline" : "full",
        commandLinks.showing,
      );
      return withEvidence(commandLinks, room, copy, address.documentId, context, {
        ...readSuccess(rendered),
        revision: revision(copy, commandLinks.scope),
      });
    });
  }

  async function readText(
    room: AgentRoomRead,
    copy: LoroDocument,
    documentId: string,
    context: WriteContext,
  ): Promise<InternalWriteResult> {
    const commandLinks = await links(documentId, copy, context);
    const blocks = blocksOf(copy);
    const bodies = commandLinks.codec.serializeBlockBodies(blocks);
    const items = copy.top().map((block, index) => {
      const body = bodies[index]?.body ?? "";
      commandLinks.showing.record(block.id, blocks[index] as PMNode, body);
      return { hash: "", blockId: block.id, body };
    });
    return {
      status: "success",
      text: commandLinks.codec.serialize(blocks),
      frontier: observeCut(copy, loroRoomName(room.room))(new Set(), "replace"),
      ...shownEvidence(items, commandLinks),
    };
  }

  async function readEdits(command: ReadCommand, address: Address, threadId: string, context: C) {
    const result = await options.documentEdits.read({
      documentId: address.documentId,
      threadId,
      context,
      command,
    });
    if (result.status !== "success") return status(result.status, result.message);
    return {
      status: "success" as const,
      model: { message: result.message, read: { format: "edits" as const } },
    };
  }

  async function inverse(
    command: Extract<WriteCommand, { command: "undo" | "revert" }>,
    address: Address,
    threadId: string,
    context: C,
  ): Promise<InternalWriteResult> {
    const result = await options.documentEdits.execute({
      documentId: address.documentId,
      threadId,
      context,
      command,
    });
    if (result.status !== "success") return status(result.status, result.message);
    if (result.updates?.length)
      context.frontiers?.reply?.append(address.documentId, result.updates);
    return {
      status: "success",
      ...(result.writeId ? { writeId: result.writeId } : {}),
      model: { message: result.message },
    };
  }

  async function planningDoc(
    read: AgentRoomRead,
    copy: LoroDocument,
    documentId: string,
    context: WriteContext,
    actor: MutationActor,
  ): Promise<{
    doc: LoroDocument;
    view: RoomDocs | null;
    labelIds?: readonly string[];
    uncomparable?: true;
  }> {
    const lookups = context.frontiers;
    if (!lookups?.planning) {
      if (lookups && context.responseIdentity && actor.kind === "agent")
        throw new Error(`A reply's write to ${documentId} carries no planning frontier`);
      return { doc: copy, view: null };
    }
    const { label } = await observedDocument(lookups.planning, documentId);
    const labelIds = label?.blockIds;
    const own = lookups.reply?.updates(documentId) ?? [];
    const at = label ? planningFrontiers(read.docs, label.cut, own) : null;
    const created = !at && Boolean(lookups.reply?.created(documentId));
    const frontiers = at ?? (created ? new Map([["s", []]]) : null);
    if (!frontiers)
      return { doc: copy, view: null, labelIds, ...(label ? { uncomparable: true } : {}) };
    const view = read.docs.at(frontiers, freshServerPeerId());
    return { doc: new LoroDocument(view, schema, {}, copy.codeFiletype), view, labelIds };
  }

  function emptyDocument(doc: LoroDocument): boolean {
    return doc.codeFiletype === null ? isEmptyDocument(blocksOf(doc)) : !doc.blocks()[0]?.text();
  }

  async function create(
    command: Extract<WriteCommand, { command: "create" }>,
    address: Address,
    threadId: string,
    context: WriteContext,
  ): Promise<InternalWriteResult> {
    if (address.fragment)
      return status("invalid_write", `${command.command} does not accept a #fragment in file.`);
    const actor = mutationActor(threadId, address.documentId, context);
    const content = command.content ?? "";
    return withRoom(address.documentId, context, async (read, copy) => {
      const parsed = parseForCommand(codecFor(copy), content);
      if (!parsed.ok) return status("invalid_write", parsed.message);
      const existing = !emptyDocument(copy);
      const planned = await planningDoc(read, copy, address.documentId, context, actor);
      try {
        const shown = (await context.shownLinks?.(address.documentId)) ?? [];
        const commandLinks = await links(address.documentId, planned.doc, context, {
          written: parsed.parsed.blocks,
          shown,
        });
        const assigner = linkAssigner(address.documentId, commandLinks, shown, context);
        let plan: Plan;
        if (!emptyDocument(planned.doc)) {
          const mergeParams: ResolveWriteParams = {
            command: content ? "replace" : "remove",
            documentAddress: address,
            content,
            parsedContent: content ? parsed.parsed : undefined,
          };
          const merged = planned.uncomparable
            ? transcriptMerge(
                copy,
                (await context.frontiers?.planningShown?.(address.documentId)) ?? [],
                commandLinks,
                (doc) => planWholeDocument({ doc, codec: commandLinks.codec }, mergeParams),
              )
            : null;
          if (merged !== null && typeof merged !== "string")
            return errorResponse(merged.error.code, merged.error.message, address.filePath);
          const resolved = resolveOverwrite(
            {
              doc: planned.doc,
              codec: commandLinks.codec,
              links: assigner,
            },
            address,
            merged !== null ? { content: merged } : { content, parsedContent: parsed.parsed },
            (merged ?? content).length === 0,
          );
          if (!resolved.ok)
            return errorResponse(resolved.error.code, resolved.error.message, address.filePath);
          if (resolved.edits.length === 0)
            return await withEvidence(commandLinks, read, copy, address.documentId, context, {
              ...formatUnchangedSuccess(),
            });
          plan = { edits: resolved.edits };
        } else {
          plan = {
            blocks: assigner.assignSpan([], parsed.parsed.blocks),
          };
        }
        const result = await finish({
          command,
          threadId,
          context,
          read,
          copy,
          planDoc: planned.doc,
          labelIds: planned.labelIds,
          assigner,
          links: commandLinks,
          actor,
          address,
          plan,
        });
        if (!existing && result.status === "success")
          context.frontiers?.reply?.noteCreated(address.documentId);
        return result;
      } finally {
        planned.view?.free();
      }
    });
  }

  async function mutate(
    command: Extract<WriteCommand, { command: "edit" }>,
    address: Address,
    threadId: string,
    context: WriteContext,
  ): Promise<InternalWriteResult> {
    const items = command.edits.map((item, index) => ({
      from: item.from,
      blocks: item.from ? context.editCopies?.get(index) : undefined,
      selectors: {
        command: item.position ? ("insert" as const) : ("replace" as const),
        content: item.newText,
        find: item.oldText,
        in: item.position && item.oldText === undefined ? undefined : item.in,
        around: item.around,
        all: item.all,
        position: item.position,
        ...(item.position && item.oldText === undefined && !Array.isArray(item.in)
          ? { [item.position]: item.in }
          : {}),
      },
    }));
    for (const [index, { from, blocks }] of items.entries()) {
      if (!from) continue;
      const prefix = `edits[${index}]: `;
      if (!blocks) return status("invalid_write", prefix + MISSING_COPIED_NODES_MESSAGE);
      if (blocks.length === 0)
        return status("invalid_write", `${prefix}from selected no blocks in ${from.path}.`);
    }
    const stored = items.flatMap(({ blocks }) => blocks ?? []);
    const actor = mutationActor(threadId, address.documentId, context);
    return withRoom(address.documentId, context, async (read, copy) => {
      const planned = await planningDoc(read, copy, address.documentId, context, actor);
      try {
        const shown = (await context.shownLinks?.(address.documentId)) ?? [];
        const commandLinks = await links(address.documentId, planned.doc, context, {
          stored,
          shown,
        });
        const params: ResolveWriteParams[] = items.map(({ selectors, blocks }) => ({
          ...selectors,
          documentAddress: address,
          blocks,
        }));
        let merged: string | null = null;
        if (planned.uncomparable) {
          const transcript = transcriptMerge(
            copy,
            (await context.frontiers?.planningShown?.(address.documentId)) ?? [],
            commandLinks,
            (doc) =>
              planWrites(
                view,
                { doc, codec: commandLinks.codec, labelIds: planned.labelIds },
                params,
              ),
          );
          if (typeof transcript === "string") merged = transcript;
          else if (transcript && transcript.error.code !== "not_found")
            return errorResponse(transcript.error.code, transcript.error.message, address.filePath);
        }
        const resolveOn = async (doc: LoroDocument) => {
          const plan =
            merged === null
              ? planWrites(
                  view,
                  { doc, codec: commandLinks.codec, labelIds: planned.labelIds },
                  params,
                )
              : planWholeDocument(
                  { doc, codec: commandLinks.codec },
                  {
                    command: "replace",
                    documentAddress: address,
                    content: merged,
                  },
                );
          if (plan.ok && plan.written.length > 0)
            await options.links.prepare({
              documentId: address.documentId,
              written: plan.written,
              context,
            });
          const assigner = linkAssigner(address.documentId, commandLinks, shown, context);
          return { assigner, resolved: plan.ok ? plan.assign(assigner) : plan };
        };
        let planDoc = planned.doc;
        let { assigner, resolved } = await resolveOn(planDoc);
        if (
          planDoc !== copy &&
          params.some((item) => item.find !== undefined) &&
          (resolved.ok
            ? params.every((item) => item.find === undefined || item.in === undefined) &&
              missingTarget(resolved.edits, copy)
            : resolved.error.code === "not_found")
        ) {
          const latest = await resolveOn(copy);
          if (latest.resolved.ok || !resolved.ok) {
            planDoc = copy;
            ({ assigner, resolved } = latest);
          }
        }
        if (!resolved.ok) {
          const failed = errorResponse(
            resolved.error.code,
            resolved.error.message,
            address.filePath,
            typeof resolved.error.details?.documentBlocks === "number"
              ? resolved.error.details.documentBlocks
              : undefined,
          );
          return resolved.error.code === "not_found"
            ? withCurrentText(failed, read, copy, commandLinks, address, context)
            : failed;
        }
        if (resolved.edits.length === 0) {
          const unchanged = formatUnchangedSuccess();
          const notice = spellingOnlyNotice(commandLinks.codec, command.edits, view.cleanQuoted);
          if (notice) unchanged.model = { ...unchanged.model, notice };
          if (planDoc !== copy) {
            const now = await resolveOn(copy);
            if (now.resolved.ok && now.resolved.edits.length > 0)
              return withCurrentText(
                { ...unchanged, model: { unchanged: true, message: CHANGED_SINCE_READ } },
                read,
                copy,
                commandLinks,
                address,
                context,
              );
          }
          return await withEvidence(
            commandLinks,
            read,
            copy,
            address.documentId,
            context,
            unchanged,
          );
        }
        return await finish({
          command,
          threadId,
          context,
          read,
          copy,
          planDoc,
          labelIds: planned.labelIds,
          assigner,
          links: commandLinks,
          actor,
          address,
          plan: {
            edits: resolved.edits,
            ...(resolved.caret ? { caret: resolved.caret } : {}),
            replacements: resolved.replacements,
          },
          copiedSources: items.flatMap(({ from, blocks }) =>
            from && blocks ? [{ from: from.path, blocks: blocks.length }] : [],
          ),
        });
      } finally {
        planned.view?.free();
      }
    });
  }

  type Plan =
    | {
        edits: readonly ResolvedEdit[];
        caret?: { block: number; offset: number };
        replacements?: number;
      }
    | { blocks: readonly Block[] };

  function transcriptMerge(
    copy: LoroDocument,
    shown: readonly ShownBlock[],
    commandLinks: CommandLinks,
    planOn: (doc: LoroDocument) => WritePlan,
  ): string | ResolveWriteFailure | null {
    const now = copy.top();
    const bodies = new Map(shown.map(({ blockId, body }) => [blockId, body]));
    if (!now.some(({ id }) => bodies.has(id))) return null;
    const theirs = blocksOf(copy);
    const base: PMNode[] = [];
    for (const [index, block] of now.entries()) {
      const body = bodies.get(block.id);
      if (body === undefined) {
        base.push(theirs[index]);
        continue;
      }
      const parsed = commandLinks.codec.parse(body).blocks;
      if (parsed.length !== 1) return null;
      base.push(withId(parsed[0] as PMNode, block.id));
    }
    const scratch = RoomDocs.create(shapeSchemaOf(schema), freshServerPeerId());
    try {
      writeDocument(scratch, shapeBlocksOf(schema.topNodeType.create(null, base)));
      const read = new LoroDocument(scratch, schema, {}, copy.codeFiletype);
      const plan = planOn(read);
      const resolved = plan.ok ? plan.assign("preassigned") : plan;
      if (!resolved.ok) return resolved;
      if (resolved.edits.length > 0) {
        const applied = applyEdits(read, resolved.edits);
        if (!applied.ok) throw new Error(applied.error.message);
      }
      const merged = contentMerge(schema, base, theirs, blocksOf(read));
      return commandLinks.codec.serialize(
        merged.blocks.map((block) => withoutBlockIds(block) as PMNode),
      );
    } finally {
      scratch.free();
    }
  }

  function withId(node: PMNode, id: string): PMNode {
    const json = node.toJSON() as { attrs?: Record<string, unknown> };
    return schema.nodeFromJSON({ ...json, attrs: { ...json.attrs, id } });
  }

  async function finish(edit: {
    command: WriteCommand;
    threadId: string;
    context: WriteContext;
    read: AgentRoomRead;
    copy: LoroDocument;
    planDoc: LoroDocument;
    labelIds?: readonly string[];
    assigner: WriteLinkAssigner;
    links: CommandLinks;
    actor: MutationActor;
    address: Address;
    plan: Plan;
    copiedSources?: AgentEditCopy[];
  }): Promise<InternalWriteResult> {
    const { command, threadId, context, read, copy, planDoc, actor, address, plan } = edit;
    const docId = address.documentId;
    if (planDoc !== copy && "edits" in plan && missingTarget(plan.edits, copy))
      return withCurrentText(
        returnedWriteResult("block_gone"),
        read,
        copy,
        edit.links,
        address,
        context,
      );
    const planned = snapshotProjected(planDoc.project(), edit.links.codec);
    const textBefore = blocksOf(copy);
    const since = read.docs.writeVersion();
    const stampAiOrigin = actor.kind === "agent" && planDoc.codeFiletype === null;
    const beforeText = stampAiOrigin ? textblockContents(blocksOf(planDoc)) : null;
    const fullReplaced = new Set<string>();
    const editedWithInsert = new Set<string>();
    if (stampAiOrigin && "edits" in plan) {
      for (const item of plan.edits) {
        if (item.kind !== "ops") continue;
        const blockId = item.block.id;
        const oldLen = beforeText?.get(blockId)?.length ?? 0;
        let hasInsert = false;
        for (const op of item.ops) {
          if (op.kind === "insert") {
            hasInsert = true;
          } else if (op.kind === "text" && op.splices.some((s) => s.content.size > 0)) {
            hasInsert = true;
            const onlySplice = op.splices.length === 1 ? op.splices[0] : undefined;
            if (
              oldLen > 0 &&
              op.path.length === 0 &&
              onlySplice &&
              onlySplice.from === 0 &&
              onlySplice.to >= oldLen
            ) {
              fullReplaced.add(blockId);
            }
          }
        }
        if (hasInsert) editedWithInsert.add(blockId);
      }
    }
    planDoc.write = actor.kind === "agent" ? { by: { turn: actor.turnId } } : {};
    let changed: string[] = [];
    let deleted: string[] = [];
    let textEnds: TextEnd[] = [];
    if ("edits" in plan) {
      const applied = applyEdits(planDoc, plan.edits);
      if (!applied.ok)
        return errorResponse(applied.error.code, applied.error.message, address.filePath);
      ({ changedBlocks: changed, deletedBlocks: deleted, textEnds } = applied);
    } else {
      changed = planDoc.insertBlocks(null, { blocks: [...plan.blocks] }).map((ref) => ref.id);
    }
    if (stampAiOrigin && beforeText) {
      const model = context.responseIdentity?.model;
      let originMutated = false;
      for (const [id, text, topId] of textblocksWithTop(blocksOf(planDoc))) {
        if (text.length === 0) continue;
        const oldText = beforeText.get(id);
        let event: { kind: "ai_create" | "ai_edit"; model?: string } | null = null;
        if (oldText === undefined || fullReplaced.has(id)) {
          event = { kind: "ai_create", model };
        } else if (
          editedWithInsert.has(id) ||
          (topId !== id && editedWithInsert.has(topId) && text !== oldText)
        ) {
          event = { kind: "ai_edit", model };
        }
        if (!event) continue;
        const prev = readBlockOrigin(planDoc.docs, id);
        const next = mergeParagraphOrigin(prev, event, (oldText?.length ?? 0) === 0);
        if (next !== undefined && next !== prev && writeBlockOrigin(planDoc.docs, id, next)) {
          originMutated = true;
        }
      }
      if (originMutated) {
        planDoc.docs.commit(planDoc.docs.structure, { by: { turn: actor.turnId } });
      }
    }
    const plannedCaret = planCaret({
      docs: planDoc.docs,
      blocks: blocksOf(planDoc),
      kind: caretKind(command),
      resolved: "edits" in plan ? plan.caret : undefined,
      textEnds,
      touched: new Set(changed),
    });
    const exported = (planDoc === copy ? copy.docs : planDoc.docs).exportSince(since);
    if (exported.size === 0)
      return withEvidence(edit.links, read, copy, docId, context, formatUnchangedSuccess());
    if (edit.assigner.minted.length > 0) {
      await options.links.registerAhead(edit.assigner.minted);
      await options.links.prepare({
        documentId: docId,
        refs: edit.assigner.minted.map((mint) => mint.ref),
        addresses: edit.assigner.minted.map((mint) => mint.address),
        context,
      });
    }
    const identity = await nextWriteIdentity(docId, threadId, context, command.tool_use_id);
    let batch = encodeEnvelope(exported);
    if (planDoc !== copy && copy.docs.importBatch(decodeEnvelope(batch)).restore.length)
      batch = encodeEnvelope(copy.docs.exportSince(since));
    copy.forget();
    const textAfter = blocksOf(copy);
    const written = [...decodeEnvelope(batch).keys()];
    const caret = settleCaret(copy.docs, plannedCaret, textBefore, textAfter);
    await rooms.save(
      read.room,
      batch,
      {
        documentId: docId,
        room: read.room,
        edit: editSince(
          copy.docs,
          since,
          copy.codeFiletype === null ? written : written.filter((key) => key !== STRUCTURE_KEY),
        ),
        wId: identity.ordinal,
        ...(identity.toolCallId ? { toolCallId: identity.toolCallId } : {}),
        threadId,
        turnId: actor.kind === "agent" ? actor.turnId : null,
        ...(actor.kind === "agent" && actor.responseId
          ? { authoringResponseId: actor.responseId }
          : {}),
        actor,
        delta: captureDelta(textBefore, textAfter),
      },
      context,
      caret,
    );
    context.frontiers?.reply?.append(docId, [batch]);
    const echoProjected = copy.project();
    const shown = new Set(echoProjected.map((block) => block.key));
    const deletedKeys = deleted.filter((key) => !shown.has(key));
    const newAheadLinks = [
      ...new Set(
        edit.assigner.minted
          .filter((mint) => {
            const parsed = parseLinkRef(mint.ref);
            return parsed?.kind === "ahead" && !parsed.targetDocumentId;
          })
          .map((mint) => mint.address),
      ),
    ];
    const result = renderReceipt(
      view,
      edit.links.showing,
      {
        commandName: command.command,
        touchedBlocks: changed,
        deletedBlocks: deletedKeys,
        labelIds: edit.labelIds,
      },
      planned,
      snapshotProjected(echoProjected, edit.links.codec),
      {
        revision: revision(copy, edit.links.scope),
        writeId: editHandle(identity.ordinal),
        replacements: "edits" in plan ? plan.replacements : undefined,
        editCount:
          command.command === "edit"
            ? (("edits" in plan ? plan.replacements : undefined) ?? command.edits.length)
            : undefined,
        copiedSources: edit.copiedSources,
        ...(newAheadLinks.length > 0 ? { newAheadLinks } : {}),
      },
    );
    return withEvidence(edit.links, read, copy, docId, context, result, {
      ownRemoved: new Set(deletedKeys),
    });
  }

  function withEvidence(
    commandLinks: CommandLinks,
    read: AgentRoomRead,
    copy: LoroDocument,
    documentId: string,
    context: WriteContext,
    result: InternalWriteResult,
    own: { ownRemoved?: ReadonlySet<string> } = {},
  ): Promise<InternalWriteResult> {
    return recordObservation(result, {
      view,
      copy,
      room: read.room,
      documentId,
      recording: context.frontiers?.recording,
      planning: context.frontiers?.planning,
      ownTurn: context.turnId ?? null,
      ownRemoved: own.ownRemoved ?? new Set(),
      authorOfTurn: options.authorOfTurn,
      onFailed: (cause) => options.onObservationFailed?.({ documentId, cause }),
    }).then((observed) => ({
      ...observed,
      ...shownEvidence(renderedItems(observed.model), commandLinks),
    }));
  }

  function withCurrentText(
    result: InternalWriteResult,
    read: AgentRoomRead,
    copy: LoroDocument,
    commandLinks: CommandLinks,
    address: Address,
    context: WriteContext,
  ): Promise<InternalWriteResult> {
    const selection = selectReadBlocks(view, copy, { path: address.filePath }, address);
    if (!selection.ok) return Promise.resolve(result);
    const { model: payload } = readSuccess(
      renderRead(view, selection, commandLinks.codec, "full", commandLinks.showing),
    );
    return withEvidence(commandLinks, read, copy, address.documentId, context, {
      ...result,
      model: { ...result.model, ...payload },
      revision: revision(copy, commandLinks.scope),
    });
  }

  function missingTarget(edits: readonly ResolvedEdit[], current: LoroDocument): boolean {
    return edits.some((edit) => {
      if (edit.kind === "insert" || !edit.block) return false;
      if (current.shape(edit.block.id) !== undefined) return false;
      return !(
        edit.kind === "ops" &&
        edit.ops.some(({ kind }) => kind === "text") &&
        canRestoreDraftBlock(current.docs, edit.block.id)
      );
    });
  }

  function linkAssigner(
    documentId: string,
    commandLinks: CommandLinks,
    shown: Parameters<typeof createWriteLinkAssigner>[0]["shown"],
    context: WriteContext,
  ): WriteLinkAssigner {
    return createWriteLinkAssigner({
      scope: commandLinks.scope,
      shown,
      ...(context.uploadsChat ? { uploadsChat: context.uploadsChat } : {}),
      ...(options.onLinkSpliceFallback
        ? { onSpliceFallback: (reason) => options.onLinkSpliceFallback?.({ documentId, reason }) }
        : {}),
    });
  }

  async function nextWriteIdentity(
    docId: string,
    threadId: string,
    context: WriteContext,
    commandToolUseId?: string,
  ) {
    const ordinal = await options.ordinals.reserveWriteOrdinal(docId, threadId);
    const toolCallId = commandToolUseId ?? context.tool_use_id;
    return { ordinal, ...(toolCallId ? { toolCallId } : {}) };
  }

  function mutationActor(threadId: string, docId: string, context: WriteContext): MutationActor {
    if (context.actor) return context.actor;
    const turnId =
      context.turnId ??
      `${threadId}:${docId}:turn-${autoTurnIdNonce}-${(++autoTurnCounter).toString(36)}`;
    return {
      kind: "agent",
      turnId,
      threadId,
      responseId: context.responseIdentity?.modelResponseId,
    };
  }
}

const CHANGED_SINCE_READ =
  "It has been edited since you read it; the block lines below are its current text.";

const MISSING_COPIED_NODES_MESSAGE = "This deployment can't copy: the source blocks are missing.";

function caretKind(command: WriteCommand) {
  if (command.command === "edit") {
    if (command.edits.every((item) => item.oldText !== undefined)) return "find";
    if (command.edits.every((item) => item.oldText === undefined && item.newText === ""))
      return "remove";
    return "blocks";
  }
  return "blocks";
}

function textblocksWithTop(blocks: readonly PMNode[]): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = [];
  for (const top of blocks) {
    const topId = typeof top.attrs.id === "string" ? top.attrs.id : "";
    if (top.isTextblock) {
      if (topId && emptyParagraphOf(topId) === undefined) out.push([topId, top.textContent, topId]);
      continue;
    }
    top.descendants((node) => {
      if (!node.isTextblock) return true;
      const id = node.attrs.id;
      if (typeof id === "string" && emptyParagraphOf(id) === undefined) {
        out.push([id, node.textContent, topId || id]);
      }
      return false;
    });
  }
  return out;
}

function textblockContents(blocks: readonly PMNode[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, text] of textblocksWithTop(blocks)) out.set(id, text);
  return out;
}
