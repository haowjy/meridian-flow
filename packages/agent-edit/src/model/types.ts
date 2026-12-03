import type { Fragment } from "prosemirror-model";
import type { Block } from "../codec-types.js";
import type { LoroBlock } from "./loro-model.js";

export interface TextSplice {
  from: number;
  to: number;
  content: Fragment;
}

export interface FormatRange {
  from: number;
  to: number;
  mark: string;
  attrs: Record<string, unknown> | null;
}

export type EditOp =
  | { kind: "text"; path: readonly number[]; splices: TextSplice[]; formats: FormatRange[] }
  | {
      kind: "insert";
      path: readonly number[];
      after: number;
      nodes: readonly Block[];
    }
  | { kind: "delete"; path: readonly number[] }
  | {
      kind: "attrs";
      path: readonly number[];
      attrs: Record<string, unknown>;
      unit?: number;
    };

export interface TextEnd {
  block: string;
  offset: number;
}

export type EditOpsResult =
  | { ok: true; textEnds: TextEnd[] }
  | { ok: false; code: "invalid_write"; message: string };

export type EditorOf = (unit: number) => string | undefined;

export interface ProjectedBlock {
  ref: LoroBlock;
  key: string;
  node: Block;
}

declare const fullProjection: unique symbol;
export type DocumentProjection = readonly ProjectedBlock[] & { readonly [fullProjection]: true };
