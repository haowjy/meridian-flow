import { parseToolAddress } from "@meridian/contracts/address";
import { type ProjectContextTreeScheme, sourcePathOf } from "@meridian/contracts/protocol";

export type TreeLocation = { scheme: ProjectContextTreeScheme; path: string; mountAlias?: string };

export function treeRouteLocation(uri: string): TreeLocation | null {
  const address = parseToolAddress(uri);
  if (!address) return null;
  if (address.mount.kind === "mount")
    return { scheme: "space", mountAlias: address.mount.alias, path: `/${address.path}` };
  const location = sourcePathOf(address);
  return location && { ...location, path: `/${location.path}` };
}
