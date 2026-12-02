import { t } from "@lingui/core/macro";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";

export function schemeLabel(scheme: ProjectContextTreeScheme): string;
export function schemeLabel(scheme: ProjectContextTreeScheme | null | undefined): string | null;
export function schemeLabel(scheme: ProjectContextTreeScheme | null | undefined): string | null {
  switch (scheme) {
    case null:
    case undefined:
      return null;
    case "space":
      return t`Project files`;
    case "home":
      return t`Your files`;
    case "scratch":
      return t`Scratch`;
    case "uploads":
      return t`Uploads`;
  }
}
