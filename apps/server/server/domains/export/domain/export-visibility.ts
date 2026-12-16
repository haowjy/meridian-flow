import { visibleMountedPath } from "@meridian/contracts/address";
import { AGENTS_ROOT } from "@meridian/contracts/agents";

// Space exports own the Agent tree; cross-Space mounts do not.
export function spaceExportPath(path: string): boolean {
  return path === AGENTS_ROOT || path.startsWith(`${AGENTS_ROOT}/`) || visibleMountedPath(path);
}
