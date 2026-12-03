import { t } from "@lingui/core/macro";
import type { SpaceRole } from "@meridian/contracts/projects";

export function spaceRoleLabel(role: SpaceRole): string {
  switch (role) {
    case "owner":
      return t`Owner`;
    case "edit":
      return t`Editor`;
    case "comment":
      return t`Commenter`;
    case "read":
      return t`Viewer`;
  }
}
