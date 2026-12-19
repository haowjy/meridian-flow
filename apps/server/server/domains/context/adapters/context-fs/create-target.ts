import {
  classifyFiletype,
  documentFilenameAt,
  type Filetype,
  type ParsedDocumentFilename,
  type ProjectContextTreeScheme,
  readSegment,
  sourceAddress,
  splitExtension,
} from "@meridian/contracts/protocol";
import { Err, Ok, type Result } from "../../../../shared/result.js";
import { splitPath } from "../../context/paths.js";
import type { AdapterFault } from "../../ports/context-adapter.js";

export type CreateTarget = {
  dir: string[];
  name: string;
  extension: string;
  filetype: Filetype;
  suffix?: string;
};

type CreateTargetInput = {
  parsedFilename?: ParsedDocumentFilename;
};

function parseTarget(
  scheme: ProjectContextTreeScheme,
  path: string,
  input: CreateTargetInput,
): Result<{ dir: string[]; parsed: ParsedDocumentFilename }, AdapterFault> {
  const { dir, filename } = splitPath(path);
  if (!filename) return Err({ code: "io_error", message: "Cannot create source root" });
  if (input.parsedFilename) return Ok({ dir, parsed: input.parsedFilename });
  const parsed = documentFilenameAt(sourceAddress(scheme, path));
  return parsed.ok ? Ok({ dir, parsed: parsed.value }) : Err(parsed.error);
}

export function resolveCreateTarget(
  scheme: ProjectContextTreeScheme,
  path: string,
  input: CreateTargetInput = {},
): Result<CreateTarget, AdapterFault> {
  const target = parseTarget(scheme, path, input);
  if (!target.ok) return target;
  const { dir, parsed } = target.value;
  if (classifyFiletype(parsed.filetype).kind !== "tracked") {
    return Err(binaryTrackedWriteFault(path));
  }
  const { suffix } = readSegment(splitPath(path).filename);
  return Ok({ dir, ...parsed, ...(suffix ? { suffix } : {}) });
}

export function resolveBinaryTarget(
  _scheme: ProjectContextTreeScheme,
  path: string,
  storage: { fileType: string; mimeType?: string; filename?: { name: string; extension: string } },
): Result<{ dir: string[]; name: string; extension: string }, AdapterFault> {
  const { dir, filename } = splitPath(path);
  if (!filename) return Err({ code: "io_error", message: "Cannot create source root" });
  if (storage.filename) return Ok({ dir, ...storage.filename });
  const leaf = readSegment(filename).name.trim();
  if (!leaf || leaf === "." || leaf === "..") {
    return Err({
      code: "invalid_name",
      message: "A document name must have a nonempty stem",
    });
  }
  return Ok({ dir, ...splitExtension(leaf) });
}

export const DEFAULT_EDITABLE_FILETYPE = "markdown";

export function binaryTrackedWriteFault(path: string): AdapterFault {
  return {
    code: "invalid_operation",
    message: `Cannot create or write ${path} as a tracked text document; binary content must use the upload flow`,
  };
}
