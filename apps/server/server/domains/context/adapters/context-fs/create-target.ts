import {
  classifyFiletype,
  type FileArrival,
  type Filetype,
  fileKindOf,
  type ProjectContextTreeScheme,
  readSegment,
  sourceAddress,
} from "@meridian/contracts/protocol";
import { Err, Ok, type Result } from "../../../../shared/result.js";
import { splitPath } from "../../context/paths.js";
import type { AdapterFault } from "../../ports/context-adapter.js";

/** Where a new tracked document goes and its whole stored name, as `fileKindOf` decides it. */
export type CreateTarget = { dir: string[]; name: string; filetype: Filetype };

export function resolveCreateTarget(
  scheme: ProjectContextTreeScheme,
  path: string,
  arrival: FileArrival = "typed",
): Result<CreateTarget, AdapterFault> {
  const { dir, filename } = splitPath(path);
  if (!filename) return Err({ code: "io_error", message: "Cannot create source root" });
  const kind = fileKindOf({ address: sourceAddress(scheme, path), arrival });
  if (!kind.ok) return Err(kind.error);
  if (classifyFiletype(kind.value.filetype).kind !== "tracked")
    return Err(binaryTrackedWriteFault(path));
  return Ok({ dir, name: kind.value.name, filetype: kind.value.filetype });
}

/** A stored file is named exactly as its address spells it. */
export function resolveBinaryTarget(
  path: string,
): Result<{ dir: string[]; name: string }, AdapterFault> {
  const { dir, filename } = splitPath(path);
  if (!filename) return Err({ code: "io_error", message: "Cannot create source root" });
  const name = readSegment(filename).name.trim();
  if (!name || name === "." || name === "..")
    return Err({ code: "invalid_name", message: "A document name must have a nonempty stem" });
  return Ok({ dir, name });
}

export const DEFAULT_EDITABLE_FILETYPE = "markdown";

export function binaryTrackedWriteFault(path: string): AdapterFault {
  return {
    code: "invalid_operation",
    message: `Cannot create or write ${path} as a tracked text document; binary content must use the upload flow`,
  };
}
