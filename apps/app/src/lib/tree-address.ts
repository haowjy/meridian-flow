import { parseToolAddress } from "@meridian/contracts/address";
import { type ProjectContextTreeScheme, sourcePathOf } from "@meridian/contracts/protocol";

export type TreeLocation = { scheme: ProjectContextTreeScheme; path: string };

export function treeRouteLocation(uri: string): TreeLocation | null {
  const address = parseToolAddress(uri);
  const location = address && sourcePathOf(address);
  return location && { ...location, path: `/${location.path}` };
}
