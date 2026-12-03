import type { ParsedContentWithSpans } from "@meridian/markup";
import type { Block } from "../codec-types.js";
import type { LoroBlock } from "../model/loro-model.js";
import type { BlockScope } from "../view/document-view.js";
import type { SplicedGroup, TextWindow } from "./find.js";

export type PlannedStep =
  | { kind: "remove"; scope: BlockScope }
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
