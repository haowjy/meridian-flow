import { inMap } from "./handles.js";
import type { RoomDocs } from "./room-docs.js";
import { type BlockId, overrideMap } from "./shape.js";
import { shownOverrideOf } from "./structure.js";

export type StoredParagraphOrigin = "typed" | "pasted" | "ai" | "mixed";
export type ParagraphOriginKind = StoredParagraphOrigin | "unknown";

export interface ParsedParagraphOrigin {
  origin: ParagraphOriginKind;
  model?: string;
}

export type ParagraphOriginEvent =
  | { kind: "typed" }
  | { kind: "pasted" }
  | { kind: "ai_create"; model?: string }
  | { kind: "ai_edit"; model?: string };

// Any client can write the origin map and the model rides along in product telemetry, so only a
// model-id shape survives: never free text.
const ORIGIN_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;

function sanitizeModel(model: string | undefined): string | undefined {
  const trimmed = model?.trim();
  return trimmed && ORIGIN_MODEL.test(trimmed) ? trimmed : undefined;
}

export function parseParagraphOrigin(raw: string | undefined): ParsedParagraphOrigin {
  if (typeof raw !== "string" || raw.length === 0) return { origin: "unknown" };
  if (raw === "typed") return { origin: "typed" };
  if (raw === "pasted") return { origin: "pasted" };
  if (raw === "ai") return { origin: "ai" };
  if (raw.startsWith("ai:")) {
    const model = sanitizeModel(raw.slice(3));
    return model ? { origin: "ai", model } : { origin: "ai" };
  }
  if (raw === "mixed") return { origin: "mixed" };
  if (raw.startsWith("mixed:")) {
    const model = sanitizeModel(raw.slice(6));
    return model ? { origin: "mixed", model } : { origin: "mixed" };
  }
  return { origin: "unknown" };
}

export function encodeParagraphOrigin(origin: StoredParagraphOrigin, model?: string): string {
  if (origin === "ai" || origin === "mixed") {
    const clean = sanitizeModel(model);
    return clean ? `${origin}:${clean}` : origin;
  }
  return origin;
}

export function mergeParagraphOrigin(
  prev: string | undefined,
  event: ParagraphOriginEvent,
  blockWasEmpty: boolean,
): string | undefined {
  const parsed = parseParagraphOrigin(prev);

  if (event.kind === "typed" || event.kind === "pasted") {
    if (parsed.origin === "unknown") {
      // Existing paragraphs with text and no origin stay unknown; only empty/new blocks take an initial origin.
      return blockWasEmpty ? encodeParagraphOrigin(event.kind) : undefined;
    }
    if (parsed.origin === "typed") {
      return event.kind === "typed" ? "typed" : "mixed";
    }
    if (parsed.origin === "pasted") {
      return event.kind === "pasted" ? "pasted" : "mixed";
    }
    if (parsed.origin === "ai" || parsed.origin === "mixed") {
      return encodeParagraphOrigin("mixed", parsed.model);
    }
    return undefined;
  }

  if (event.kind === "ai_create") {
    return encodeParagraphOrigin("ai", event.model);
  }

  // event.kind === "ai_edit"
  if (blockWasEmpty) {
    return encodeParagraphOrigin("ai", event.model);
  }
  if (parsed.origin === "ai") {
    return encodeParagraphOrigin("ai", event.model ?? parsed.model);
  }
  return encodeParagraphOrigin("mixed", event.model ?? parsed.model);
}

/**
 * Combine origins when text from `source` moves into `target` (a split into a new block or a join
 * of two blocks). Empty sides contribute nothing.
 */
export function combineParagraphOrigins(
  targetRaw: string | undefined,
  targetWasEmpty: boolean,
  sourceRaw: string | undefined,
  sourceWasEmpty: boolean,
): string | undefined {
  if (sourceWasEmpty) return targetRaw;
  if (targetWasEmpty) return sourceRaw;

  const target = parseParagraphOrigin(targetRaw);
  const source = parseParagraphOrigin(sourceRaw);

  if (target.origin === "unknown" && source.origin === "unknown") return undefined;
  if (target.origin === "unknown") {
    return source.origin === "ai" || source.origin === "mixed"
      ? encodeParagraphOrigin("mixed", source.model)
      : undefined;
  }
  if (source.origin === "unknown") {
    return target.origin === "ai" || target.origin === "mixed"
      ? encodeParagraphOrigin("mixed", target.model)
      : targetRaw;
  }
  if (target.origin === source.origin) {
    if (target.origin === "typed" || target.origin === "pasted") return targetRaw;
    return encodeParagraphOrigin(target.origin, target.model ?? source.model);
  }
  return encodeParagraphOrigin("mixed", target.model ?? source.model);
}

/** Cheap direct Loro map read of a block's origin without constructing a `StructureView`. */
export function readBlockOrigin(
  docs: RoomDocs,
  blockId: BlockId,
  isDraft = docs.draft,
): string | undefined {
  const { structure } = docs;
  if (isDraft) {
    const raw = inMap(structure, overrideMap("origin"), (map) => map.get(blockId));
    const shown = shownOverrideOf(structure, raw);
    if (typeof shown === "string") return shown;
  }
  const base = inMap(structure, "origin", (map) => map.get(blockId));
  return typeof base === "string" ? base : undefined;
}

/**
 * Cheap direct Loro map write of a block's origin without constructing a `StructureView`.
 * Returns `true` iff the structure doc was mutated (caller should commit `docs.structure`).
 */
export function writeBlockOrigin(docs: RoomDocs, blockId: BlockId, value: string): boolean {
  const { structure, draft } = docs;
  const base = inMap(structure, "origin", (map) => map.get(blockId));
  if (!draft) {
    if (base === value) return false;
    inMap(structure, "origin", (map) => map.set(blockId, value));
    return true;
  }
  const overrideRaw = inMap(structure, overrideMap("origin"), (map) => map.get(blockId));
  const override = shownOverrideOf(structure, overrideRaw);
  if (base === value) {
    if (override === undefined) return false;
    inMap(structure, overrideMap("origin"), (map) => map.delete(blockId));
    return true;
  }
  if (override === value) return false;
  inMap(structure, overrideMap("origin"), (map) => map.set(blockId, value));
  return true;
}
