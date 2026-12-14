import { IMPORT_ADMISSION } from "@meridian/contracts";

export type BatchItem = { entryId: number; size: number };

export function planBatches(items: readonly BatchItem[]): BatchItem[][] {
  const batches: BatchItem[][] = [];
  for (let i = 0; i < items.length; i += IMPORT_ADMISSION.partsPerRequest) {
    batches.push(items.slice(i, i + IMPORT_ADMISSION.partsPerRequest));
  }
  return batches;
}
