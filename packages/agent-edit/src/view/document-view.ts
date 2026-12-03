import type { LoroBlock } from "../model/loro-model.js";
import type { DocumentProjection } from "../model/types.js";

export interface BlockScope {
  kind: "document" | "block" | "range" | "section" | "around";
  blocks: readonly LoroBlock[];
  startIndex: number;
  endIndex: number;
  heading?: LoroBlock;
  headingLevel?: number;
}

export type ScopeFailure =
  | {
      ok: false;
      code: "not_found" | "invalid_write";
      message: string;
      documentBlocks?: number;
    }
  | { ok: false; code: "ambiguous"; message: string; matches: LoroBlock[] };

export type ScopeResult = { ok: true; scope: BlockScope } | ScopeFailure;

export interface ScopeRequest {
  in?: unknown;
  around?: string;
  allowSlugFallback?: boolean;
  headingOnly?: string;
}

export interface DocumentViewDescriptions {
  read: string;
  edit: string;
  readPath: string;
  editPath: string;
  readIn: string;
  readAround: string;
  readFormat: string;
  editIn: string;
  editAround: string;
  oldText: string;
  copyPath: string;
  copyIn: string;
  copyFrom: string;
  grepOutputMode: string;
  pagingExamples: readonly string[];
}

export interface ViewPassage {
  excerpt: string;
  anchor?: { start: number; end: number };
}

export type PositionalScope =
  | { ok: true; kind: "block" | "range" | "around"; blockIds: readonly string[] }
  | Exclude<ScopeFailure, { code: "ambiguous" }>;

export interface DocumentNumbering {
  /** Return undefined for requests that do not use paragraph numbers (including heading slugs). */
  resolve(blockIds: readonly string[], request: ScopeRequest): PositionalScope | undefined;
  labels(blockIds: readonly string[]): ReadonlyMap<string, string>;
}

export interface DocumentView {
  readonly name: string;
  readonly descriptions: DocumentViewDescriptions;
  readonly numbering?: DocumentNumbering;
  /** Resolve non-positional requests against the destination cut. */
  resolve(projected: DocumentProjection, request: ScopeRequest): ScopeResult;
  cleanQuoted(text: string): string;

  /** Labels in document order, shared by the read, receipt and grep. */
  labels(projected: DocumentProjection): readonly string[];
  labelList(labels: readonly string[]): string;
  concurrentLabels(
    current: DocumentProjection,
    removedIds: readonly string[],
  ): ReadonlyMap<string, string>;
  outlineSections(projected: DocumentProjection): ReadonlyMap<LoroBlock, string | undefined>;
  contextBody(body: string): string;
  grepExcerpt(passage: ViewPassage, verbose: boolean): { text: string; whole: boolean };
  blockLine(label: string, body: string, outline?: { section?: string }): string;
  changeLine(
    label: string,
    was: string | undefined,
    now: string | undefined,
    moved: boolean,
  ): string;
  overwrittenLabel(blockId: string): string;
}
