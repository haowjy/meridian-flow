import { parseToolAddress } from "@meridian/contracts/address";
import type { ResolvedDocumentLink } from "@meridian/contracts/protocol";

import { schemeLabel } from "@/lib/context-area";

export function documentLocationLabel(document: ResolvedDocumentLink): string {
  const mount = parseToolAddress(document.uri)?.mount;
  const area =
    document.unmounted?.title ??
    (mount?.kind === "mount" ? mount.alias : schemeLabel(document.scheme));
  const slash = document.path.lastIndexOf("/");
  return slash > 0 ? `${area} / ${document.path.slice(0, slash)}` : area;
}
