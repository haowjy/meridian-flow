import {
  type AheadMint,
  assignOccurrences,
  rebuildOccurrences,
} from "@meridian/agent-edit/integration";
import { classifyWrittenLink, documentRef, type LinkView, parseLinkRef } from "@meridian/contracts";
import { classifyFiletype, type TrackedSchemaType } from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import { codeFileBlock, type MarkupCodec, type PMNode } from "@meridian/markup";
import {
  type LinkOccurrence,
  walkLinkOccurrences,
  writtenAddresses,
  writtenSourceTarget,
} from "@meridian/markup/links";
import type { Schema } from "prosemirror-model";
import { type CopyIdentityMap, remapCopiedBlocks } from "./copied-blocks.js";
import { aheadRegistrations } from "./document-links-port.js";
import {
  type AheadRefRegistrar,
  type DocumentLinkScopes,
  type HolderLinkScope,
  LIVE_VIEW,
} from "./ports/document-link-scope.js";

declare const boundBrand: unique symbol;

export type BoundHolder =
  | { kind: "document"; documentId: DocumentId }
  | { kind: "new"; uri: string }
  | { kind: "static" };

export interface BoundWrite {
  readonly holder: BoundHolder;
  readonly blocks: readonly PMNode[];
  readonly markdown: string;
  readonly schemaType: TrackedSchemaType;
  readonly [boundBrand]: true;
}

export type BindHolder =
  | { documentId: DocumentId }
  | {
      uri: string;
      projectId: string;
      filetype: string | null;
    };

export interface BindMarkdownInput {
  holder: BindHolder;
  markdown: string;
  view?: LinkView;
  /** Keep package-relative paths and bind only targets that already have identities. */
  keepWrittenDestinations?: boolean;
  parse?: (codec: MarkupCodec) => { blocks: readonly PMNode[] };
}

export interface BindCopiedBlocksInput {
  uri: string;
  filetype: string | null;
  sourceHolderUri: string | null;
  blocks: readonly PMNode[];
  map: CopyIdentityMap;
  aheadSettlements?: ReadonlyMap<string, string>;
}

export interface LinkBinder {
  bindMarkdown(input: BindMarkdownInput): Promise<BoundWrite>;
  bindCopiedBlocks(input: BindCopiedBlocksInput): BoundWrite;
  bindStatic(markdown: string, filetype?: string | null): BoundWrite;
}

export interface LinkBinderDeps {
  codec: MarkupCodec;
  schema: Schema;
  links: DocumentLinkScopes;
  registrar: AheadRefRegistrar;
  resolveFiletype(documentId: DocumentId): Promise<string | null>;
}

function createUnboundParser(deps: { codec: MarkupCodec; schema: Schema }) {
  return (markdown: string, filetype: string | null) => {
    const schemaType = schemaTypeOf(filetype);
    const blocks: PMNode[] =
      schemaType === "code" && filetype !== null
        ? [codeFileBlock(deps.schema, filetype, markdown)]
        : deps.codec.parse(markdown).blocks;
    return { schemaType, blocks };
  };
}

function schemaTypeOf(filetype: string | null): TrackedSchemaType {
  const classification = classifyFiletype(filetype);
  if (classification.kind === "tracked") return classification.schemaType;
  if (classification.kind === "unknown") return "document";
  throw new Error(`Cannot bind ${classification.kind} content as a tracked document`);
}

function writtenPackageLinks(
  occurrences: readonly LinkOccurrence[],
  attrs: ReturnType<typeof assignOccurrences>["attrs"],
) {
  return attrs.map((attr, index) => ({
    ...attr,
    href: occurrences[index].attrs.href,
    ref: parseLinkRef(attr.ref)?.kind === "ahead" ? null : attr.ref,
  }));
}

export function createLinkBinder(deps: LinkBinderDeps): Omit<LinkBinder, "bindMarkdown"> & {
  bindMarkdown(input: BindMarkdownInput, previous?: readonly PMNode[]): Promise<BoundWrite>;
} {
  const parseUnbound = createUnboundParser(deps);

  function boundWrite(input: Omit<BoundWrite, typeof boundBrand>): BoundWrite {
    return input as BoundWrite;
  }

  async function bind(input: BindMarkdownInput, previous: readonly PMNode[]): Promise<BoundWrite> {
    const { holder } = input;
    const view = input.view ?? LIVE_VIEW;
    const documentId = "documentId" in holder ? holder.documentId : null;
    const holderUri = "documentId" in holder ? null : holder.uri;
    const filetype =
      "documentId" in holder ? await deps.resolveFiletype(holder.documentId) : holder.filetype;
    const schemaType = schemaTypeOf(filetype);
    const boundHolder: BoundHolder = documentId
      ? { kind: "document", documentId }
      : { kind: "new", uri: holderUri ?? "" };
    const finish = (blocks: readonly PMNode[], markdown: string) =>
      boundWrite({ holder: boundHolder, blocks, markdown, schemaType });

    const { markdown } = input;
    if (schemaType === "code") return finish(parseUnbound(markdown, filetype).blocks, markdown);

    const written = input.parse?.(deps.codec).blocks ?? parseUnbound(markdown, filetype).blocks;
    const addresses = documentId ? [] : writtenAddresses(written, holderUri);
    await deps.links.prepare({
      holders: documentId ? [{ documentId, view }] : [],
      stored: previous,
      written,
      ...(documentId
        ? {}
        : {
            addresses: addresses
              .filter((target) => target.kind === "document")
              .map((target) => target.uri),
            folderAddresses: addresses
              .filter((target) => target.kind === "folder")
              .map((target) => target.uri),
            views: [view],
          }),
    });
    const scope: HolderLinkScope = documentId
      ? deps.links.holder({ documentId, view })
      : deps.links.reader({ uri: holderUri, view });
    const occurrences = walkLinkOccurrences(written);
    const assigned = assignOccurrences({
      old: walkLinkOccurrences(previous),
      written: occurrences,
      scope,
      shown: [],
    });
    if (!input.keepWrittenDestinations && assigned.minted.length > 0) {
      await deps.registrar.register(aheadRegistrations(assigned.minted));
    }
    return finish(
      rebuildOccurrences(
        written,
        occurrences,
        input.keepWrittenDestinations
          ? writtenPackageLinks(occurrences, assigned.attrs)
          : assigned.attrs,
      ),
      markdown,
    );
  }

  return {
    async bindMarkdown(input, previous = []) {
      if ("targets" in input || "hrefs" in input || "plannedHolderId" in input)
        throw new Error("Planned targets require the import binder");
      const key =
        "documentId" in input.holder
          ? { documentId: input.holder.documentId }
          : { projectId: input.holder.projectId };
      return deps.links.within(key, () => bind(input, previous));
    },

    bindCopiedBlocks(input) {
      const schemaType = schemaTypeOf(input.filetype);
      if (schemaType === "code") {
        const blocks = [...input.blocks];
        return boundWrite({
          holder: { kind: "new", uri: input.uri },
          blocks,
          markdown: blocks[0]?.textContent ?? "",
          schemaType,
        });
      }
      const blocks = remapCopiedBlocks({
        blocks: input.blocks,
        map: input.map,
        sourceHolderUri: input.sourceHolderUri,
        ...(input.aheadSettlements ? { aheadSettlements: input.aheadSettlements } : {}),
      });
      const markdown = deps.codec.serialize(blocks, {
        spellLink: ({ href }) => ({ href, address: null }),
        spellSource: ({ src }) => ({ href: src, address: null }),
      });
      return boundWrite({
        holder: { kind: "new", uri: input.uri },
        blocks,
        markdown,
        schemaType,
      });
    },

    bindStatic(markdown, filetype = null) {
      const { schemaType, blocks } = parseUnbound(markdown, filetype);
      if (schemaType !== "code" && walkLinkOccurrences(blocks).length > 0) {
        throw new Error("Static content names a link or source; bind it with bindMarkdown");
      }
      return boundWrite({ holder: { kind: "static" }, blocks, markdown, schemaType });
    },
  };
}

/** Identity overrides are an import-only capability, never on the model/editor binder. */
export interface ImportLinkBinder {
  bindPlannedCode(documentId: DocumentId, filetype: string, text: string): BoundWrite;
  bindPlannedMarkdown(
    input: PlannedMarkdownInput,
  ): Promise<{ content: BoundWrite; aheadMints: AheadMint[] }>;
}

export type PlannedMarkdownInput = {
  markdown: string;
  targets?: ReadonlyMap<number, DocumentId>;
  hrefs?: ReadonlyMap<number, string>;
  holder: { documentId: DocumentId; uri: string; projectId: string; filetype: string | null };
  planned: ReadonlySet<DocumentId>;
  plannedTargets?: ReadonlyMap<string, DocumentId>;
  keepWrittenDestinations?: boolean;
  accountId?: string;
};

export type ImportLinkBinderDeps = Pick<LinkBinderDeps, "codec" | "schema" | "links">;

export function createImportLinkBinder(deps: ImportLinkBinderDeps): ImportLinkBinder {
  const makeBound = (input: Omit<BoundWrite, typeof boundBrand>) => input as BoundWrite;

  function code(documentId: DocumentId, filetype: string, text: string): BoundWrite {
    const classification = classifyFiletype(filetype);
    if (classification.kind !== "tracked" || classification.schemaType !== "code")
      throw new Error("Planned code binding requires a code filetype");
    return makeBound({
      holder: { kind: "document", documentId },
      blocks: [codeFileBlock(deps.schema, filetype, text)],
      markdown: text,
      schemaType: "code",
    });
  }

  async function bindPlannedMarkdown(input: PlannedMarkdownInput) {
    const { holder } = input;
    const { filetype, uri: holderUri, projectId, documentId } = holder;
    const schemaType = schemaTypeOf(filetype);
    if (schemaType === "code")
      return { content: code(documentId, filetype ?? "text", input.markdown), aheadMints: [] };
    return deps.links.within({ projectId, viewer: { accountId: input.accountId } }, async () => {
      const parsed = deps.codec.parse(input.markdown).blocks;
      const spelled = walkLinkOccurrences(parsed);
      for (const occurrence of [...(input.targets?.keys() ?? []), ...(input.hrefs?.keys() ?? [])]) {
        if (!Number.isInteger(occurrence) || occurrence < 0 || occurrence >= spelled.length)
          throw new RangeError(`Invalid link occurrence: ${occurrence}`);
      }
      const occurrences = spelled.map((occurrence, index) => {
        const href = input.hrefs?.get(index);
        return href === undefined
          ? occurrence
          : { ...occurrence, attrs: { ...occurrence.attrs, href } };
      });
      const written = input.hrefs?.size
        ? rebuildOccurrences(
            parsed,
            spelled,
            occurrences.map(({ attrs }) => attrs),
          )
        : parsed;
      const writtenTargets = writtenAddresses(written, holderUri);
      await deps.links.prepare({
        holders: [],
        refs: [...(input.targets?.values() ?? [])]
          .filter((id) => !input.planned.has(id) && parseLinkRef(`doc:${id}`)?.kind === "doc")
          .map(documentRef),
        stored: [],
        written,
        addresses: writtenTargets
          .filter((target) => target.kind === "document")
          .map((target) => target.uri),
        folderAddresses: writtenTargets
          .filter((target) => target.kind === "folder")
          .map((target) => target.uri),
        views: [LIVE_VIEW],
      });
      const scope = deps.links.reader({ uri: holderUri, view: LIVE_VIEW });
      const assigned = assignOccurrences({ old: [], written: occurrences, scope, shown: [] });
      const attrs = occurrences.map((occurrence, index) => {
        if (!input.plannedTargets && !input.targets) return assigned.attrs[index];
        const destination =
          occurrence.kind === "link"
            ? classifyWrittenLink(occurrence.attrs.href, holderUri)
            : writtenSourceTarget(occurrence.attrs.href, holderUri);
        const plannedTarget =
          destination &&
          ((destination.kind === "internal" && destination.target === "document") ||
            destination.kind === "document")
            ? input.plannedTargets?.get(destination.uri)
            : undefined;
        const target = input.targets?.get(index) ?? plannedTarget;
        if (!input.targets?.has(index) && !plannedTarget) return assigned.attrs[index];
        const parsedRef = parseLinkRef(`doc:${target ?? ""}`);
        const ref = parsedRef?.kind === "doc" ? documentRef(parsedRef.documentId) : null;
        if (ref && input.planned.has(target as DocumentId)) return { ...occurrence.attrs, ref };
        const resolved = ref ? scope.resolve({ ref, href: occurrence.attrs.href }) : null;
        if (
          resolved?.kind !== "document" ||
          resolved.document.projectId !== scope.holder.projectId ||
          resolved.document.presence !== "live"
        )
          return { ...occurrence.attrs, ref: null, href: "" };
        return { ...occurrence.attrs, ref };
      });
      const nodes = rebuildOccurrences(
        parsed,
        spelled,
        input.keepWrittenDestinations ? writtenPackageLinks(occurrences, attrs) : attrs,
      );
      const keptRefs = new Set(walkLinkOccurrences(nodes).map(({ attrs }) => attrs.ref));
      const aheadMints = assigned.minted.filter(({ ref }) => keptRefs.has(ref));
      return {
        content: makeBound({
          holder: { kind: "document", documentId },
          blocks: nodes,
          markdown: input.markdown,
          schemaType,
        }),
        aheadMints,
      };
    });
  }

  return { bindPlannedCode: code, bindPlannedMarkdown };
}
