import { formatHandle, parseModelHandle } from "@meridian/contracts/handles";

export interface WriteOrdinals {
  reserveWriteOrdinal(documentId: string, threadId: string): Promise<number>;
}

export function editHandle(wId: number): string {
  return formatHandle("edit", wId);
}

export function parseEditHandle(handle: string): number | undefined {
  const parsed = parseModelHandle(handle);
  return parsed?.kind === "edit" ? parsed.n : undefined;
}
