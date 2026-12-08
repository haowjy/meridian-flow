import { t } from "@lingui/core/macro";
import { classifyDocumentKind, parseToolAddress } from "@meridian/contracts/address";
import type { ResolvedDocumentLink } from "@meridian/contracts/protocol";

import { schemeLabel } from "@/lib/context-area";

export function documentLocationLabel(document: ResolvedDocumentLink): string {
  const mount = parseToolAddress(document.uri)?.mount;
  const isCurrentSpace =
    document.scheme === "space" && !document.unmounted && mount?.kind !== "mount";
  const area = isCurrentSpace
    ? null
    : (document.unmounted?.title ??
      (mount?.kind === "mount" ? mount.alias : schemeLabel(document.scheme)));

  const slash = document.path.lastIndexOf("/");
  const folder = slash > 0 ? document.path.slice(0, slash) : "";

  if (classifyDocumentKind(document.path) === "note") {
    const contextParent = folder.replace(/(^|\/)\.context(\/.*)?$/, "").replace(/^\/+|\/+$/g, "");
    const host = [area, contextParent].filter(Boolean).join("/");
    return host ? t`Note · ${host}` : t`Note`;
  }

  if (area && folder) return `${area}/${folder}`;
  if (folder) return folder;
  return area ?? "";
}
