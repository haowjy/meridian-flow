import { PROJECT_CONTEXT_TREE_SCHEMES } from "@meridian/contracts/protocol";
import { describe, expect, it } from "vitest";

import { schemeLabel } from "./context-schemes";

describe("schemeLabel", () => {
  it("names each area with its writer-facing label", () => {
    expect(PROJECT_CONTEXT_TREE_SCHEMES.map(schemeLabel)).toEqual([
      "Manuscript",
      "Knowledge",
      "Your files",
      "Unfiled",
      "Scratch",
      "Uploads",
      ".agents",
    ]);
  });
});
