import { agentsLocationOf } from "@meridian/contracts/agents";
import { type ProjectContextTreeScheme, sourceAddress } from "@meridian/contracts/protocol";
import type { LucideIcon } from "lucide-react";

import { familyIcon } from "@/components/app/link-chip/family-icons";
import { schemeLabel } from "@/lib/context-area";

export { schemeLabel } from "@/lib/context-area";

export function areaOf(
  scheme: ProjectContextTreeScheme,
  path: string,
): { area: string; rest: string } {
  const trimmed = path.replace(/^\/+/, "");
  const at = scheme === "user" ? agentsLocationOf(sourceAddress(scheme, trimmed)) : null;
  if (at)
    return { area: "~/.agents", rest: at.path ? trimmed.slice(trimmed.indexOf("/") + 1) : "" };
  return { area: schemeLabel(scheme), rest: trimmed };
}

export function schemeLocation(scheme: ProjectContextTreeScheme, folders: readonly string[]) {
  const { area, rest } = areaOf(scheme, folders.join("/"));
  return [area, ...rest.split("/").filter(Boolean)].join(" / ");
}

export function documentPlace(scheme: ProjectContextTreeScheme, path: string) {
  return schemeLocation(scheme, path.split("/").filter(Boolean).slice(0, -1));
}

export function documentLocation(scheme: ProjectContextTreeScheme, folderPath: string): string {
  if (scheme === "manuscript") return folderPath;
  const { area, rest } = areaOf(scheme, folderPath);
  return rest ? `${area}/${rest}` : area;
}

export function schemeIcon(scheme: ProjectContextTreeScheme): LucideIcon {
  return familyIcon(scheme);
}
