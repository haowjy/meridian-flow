import type { Filetype } from "@meridian/contracts/protocol";
import { createLowlight } from "lowlight";

export const lowlight = createLowlight();

/**
 * The lowlight grammar a filetype paints with, where its name differs: lowlight's `shell` is a
 * terminal session (`#` is a prompt), and CSV has no grammar, so it would be detected as code.
 */
const GRAMMAR_FOR_FILETYPE: Partial<Record<Filetype, string>> = {
  shell: "bash",
  csv: "plaintext",
};

let commonLoaded = false;
let commonPromise: Promise<void> | null = null;

export function registerLowlightCommon(grammars: typeof import("./lowlight-common").common): void {
  if (commonLoaded) return;
  lowlight.register(grammars);
  commonLoaded = true;
}

export function ensureLowlightCommon(): Promise<void> {
  if (commonLoaded) return Promise.resolve();
  commonPromise ??= import("./lowlight-common").then(
    ({ common }) => {
      registerLowlightCommon(common);
    },
    (error) => {
      commonPromise = null;
      throw error;
    },
  );
  return commonPromise;
}

export function lowlightAs(filetype: Filetype | undefined): typeof lowlight {
  const grammar = filetype && (GRAMMAR_FOR_FILETYPE[filetype] ?? filetype);
  if (!grammar) return lowlight;
  const paint = (value: string) =>
    lowlight.registered(grammar)
      ? lowlight.highlight(grammar, value)
      : { type: "root" as const, children: [{ type: "text" as const, value }] };
  return { ...lowlight, highlight: (_language, value) => paint(value), highlightAuto: paint };
}
