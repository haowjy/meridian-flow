import { parseToolAddress } from "@meridian/contracts/address";
import {
  isProjectContextTreeScheme,
  PROJECT_CONTEXT_TREE_SCHEMES,
  type ProjectContextTreeScheme,
  sourceAddress,
  sourcePathOf,
} from "@meridian/contracts/protocol";

export type TreeLocation = { scheme: ProjectContextTreeScheme; path: string };

export function treeRouteLocation(uri: string): TreeLocation | null {
  const address = parseToolAddress(uri);
  const location = address && sourcePathOf(address);
  return location && { ...location, path: `/${location.path}` };
}

type SharedTreeScheme = Exclude<ProjectContextTreeScheme, "scratch" | "uploads">;

export function isSharedTree(scheme: unknown): scheme is SharedTreeScheme {
  if (!isProjectContextTreeScheme(scheme)) return false;
  const { kind } = sourceAddress(scheme, "").mount;
  return kind === "space" || kind === "home";
}

export const SHARED_TREE_SCHEMES = PROJECT_CONTEXT_TREE_SCHEMES.filter(isSharedTree);
