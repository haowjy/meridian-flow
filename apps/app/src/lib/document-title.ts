import { parseToolAddress } from "@meridian/contracts/address";
import { canonicalLeaf, readSegment, sourcePathOf } from "@meridian/contracts/protocol";

export function titleFromPath(path: string): string | null {
  const leaf = path.split("/").filter(Boolean).at(-1);
  return leaf ? canonicalLeaf(readSegment(leaf).name) : null;
}

export function documentTitleFromAddress(uri: string | null | undefined): string | null {
  if (!uri) return null;
  const address = parseToolAddress(uri);
  return titleFromPath(address ? (sourcePathOf(address)?.path ?? address.path) : uri);
}
