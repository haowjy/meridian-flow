import { t } from "@lingui/core/macro";
import { type Address, spaceAreaOf } from "@meridian/contracts/address";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";

export function contextArea({ mount, path }: Address): ProjectContextTreeScheme | null {
  if (mount.kind === "space") return spaceAreaOf(path)?.area ?? null;
  return mount.kind === "home" ? "user" : mount.kind;
}

export function schemeLabel(scheme: ProjectContextTreeScheme): string;
export function schemeLabel(scheme: ProjectContextTreeScheme | null | undefined): string | null;
export function schemeLabel(scheme: ProjectContextTreeScheme | null | undefined): string | null {
  switch (scheme) {
    case null:
    case undefined:
      return null;
    case "manuscript":
      return t`Manuscript`;
    case "kb":
      return t`Knowledge`;
    case "user":
      return t`Your files`;
    case "unfiled":
      return t`Unfiled`;
    case "scratch":
      return t`Scratch`;
    case "uploads":
      return t`Uploads`;
    case "agents":
      return ".agents";
  }
}
