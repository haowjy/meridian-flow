import type { ParsedContentWithSpans } from "@meridian/markup";
import type { ResolvedEdit } from "../apply/types.js";
import type { Block } from "../codec-types.js";
import type { LoroBlock } from "../model/loro-model.js";
import type { SplicedGroup, TextWindow } from "./find.js";
import type { BlockScope } from "./scope.js";

export type PlainEdit = Extract<ResolvedEdit, { kind: "insert" | "delete" }>;

export type PlannedStep =
  | { kind: "edits"; edits: PlainEdit[] }
  | {
      kind: "insert";
      after: LoroBlock | undefined;
      index: number;
      blocks: Block[];
      assign: boolean;
    }
  | { kind: "replace"; scope: BlockScope; blocks: Block[] }
  | {
      kind: "spliced";
      scope: BlockScope;
      oldGroup: Block[];
      oldText: string;
      oldSpans: ParsedContentWithSpans["spans"];
      newText: string;
      parsed: ParsedContentWithSpans;
      cuts: SplicedGroup["cuts"];
      windows: CutWindows | null;
      caret: { block: number; offset: number } | null;
    };

export interface CutWindows {
  old: TextWindow[][];
  new: TextWindow[][];
}
