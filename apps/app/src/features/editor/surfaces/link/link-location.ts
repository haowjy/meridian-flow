import { parseToolAddress } from "@meridian/contracts/address";
import { sourcePathOf } from "@meridian/contracts/protocol";

import { schemeLabel } from "@/lib/context-area";

export function documentLocationLabel(path: string, uri?: string | null): string | null {
  const address = uri ? parseToolAddress(uri) : null;
  const area = schemeLabel(address ? sourcePathOf(address)?.scheme : null);
  const slash = path.lastIndexOf("/");
  const folder = slash > 0 ? path.slice(0, slash) : null;
  if (area && folder) return `${area} / ${folder}`;
  return folder ?? area;
}
