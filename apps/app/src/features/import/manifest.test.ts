import { IMPORT_ADMISSION } from "@meridian/contracts";
import { describe, expect, it } from "vitest";
import { planBatches } from "./batching";

describe("planBatches", () => {
  it("packs files up to partsPerRequest regardless of file size", () => {
    const small = Array.from({ length: 450 }, (_, entryId) => ({ entryId, size: 10 }));
    const batches = planBatches([
      ...small,
      { entryId: 900, size: IMPORT_ADMISSION.fileBytes },
      { entryId: 901, size: 5 },
    ]);
    expect(batches.map((batch) => batch.length)).toEqual([200, 200, 52]);
    expect(batches[2][50].entryId).toBe(900);
  });
});
