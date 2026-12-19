import { t } from "@lingui/core/macro";
import { formatAddress, PERSONAL_SPACE_ALIAS, UNFILED_ROOT } from "@meridian/contracts/address";
import { agentsLocationOf, agentsRootOf } from "@meridian/contracts/agents";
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
  if (scheme === "space") {
    if (trimmed === UNFILED_ROOT || trimmed.startsWith(`${UNFILED_ROOT}/`)) {
      return {
        area: t`Unfiled`,
        rest: trimmed.slice(UNFILED_ROOT.length).replace(/^\/+/, ""),
      };
    }
  }
  const at = agentsLocationOf(sourceAddress(scheme, trimmed));
  if (at) {
    const root = agentsRootOf(at.level);
    return {
      area: formatAddress({ mount: { kind: root.scheme }, path: root.path }),
      rest: at.path,
    };
  }
  return { area: schemeLabel(scheme), rest: trimmed };
}

export function schemeLocation(scheme: ProjectContextTreeScheme, folders: readonly string[]) {
  const { area, rest } = areaOf(scheme, folders.join("/"));
  return [area, ...rest.split("/").filter(Boolean)].join(" / ");
}

export function mountLabel(
  mountAlias: string | undefined,
  resolveMount?: (alias: string | null | undefined) => { targetName: string; name?: string } | null,
): string | null {
  if (!mountAlias) return null;
  if (mountAlias === PERSONAL_SPACE_ALIAS) return t`Your files`;
  const mount = resolveMount?.(mountAlias);
  return mount?.targetName.trim() || mount?.name || mountAlias;
}

export function documentPlace(
  scheme: ProjectContextTreeScheme,
  path: string,
  mountName?: string | null,
) {
  const folders = path.split("/").filter(Boolean).slice(0, -1);
  if (mountName) return [mountName, ...folders].join(" / ");
  return schemeLocation(scheme, folders);
}

export function documentLocation(scheme: ProjectContextTreeScheme, folderPath: string): string {
  if (scheme === "space") return folderPath;
  const { area, rest } = areaOf(scheme, folderPath);
  return rest ? `${area}/${rest}` : area;
}

export function schemeIcon(scheme: ProjectContextTreeScheme): LucideIcon {
  return familyIcon(scheme);
}
