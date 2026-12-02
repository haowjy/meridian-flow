import {
  isOwnedSource,
  type ProjectContextTreeScheme,
  type SourceOwnerHandle,
  sourceAddress,
} from "@meridian/contracts/protocol";

export function projectBrowseContextUri(
  scheme: ProjectContextTreeScheme,
  path: string,
  authority?: SourceOwnerHandle,
): string {
  return (
    sourceAddress(scheme, path, isOwnedSource(scheme) ? authority : undefined).normalized || "."
  );
}
