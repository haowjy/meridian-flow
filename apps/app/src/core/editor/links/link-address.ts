import { aheadAddress, isAheadFilename } from "@meridian/contracts";
import { type Address, parseToolAddress } from "@meridian/contracts/address";
import { validateContextEntryName } from "@meridian/contracts/context-entry-validation";
import {
  classifyFiletype,
  parseDocumentFilename,
  renderFilename,
  sourceAddress,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import { contextArea } from "@/lib/context-area";

const CREATABLE_LINK_SCHEMES = ["manuscript", "kb", "user"] as const;
export type CreatableLinkScheme = (typeof CREATABLE_LINK_SCHEMES)[number];

export function isCreatableLinkScheme(scheme: string): scheme is CreatableLinkScheme {
  return (CREATABLE_LINK_SCHEMES as readonly string[]).includes(scheme);
}

export function isLinkDocumentAddress(address: Address): boolean {
  const area = contextArea(address);
  return area !== null && (area === "scratch" || area === "unfiled" || isCreatableLinkScheme(area));
}

export function linkedDocumentName(name: string): string | null {
  const parsed = parseDocumentFilename(name);
  if (!parsed.ok) return null;
  const classification = classifyFiletype(parsed.value.filetype);
  if (classification.kind !== "tracked" || classification.schemaType !== "document") return null;
  const filename = renderFilename(parsed.value.name, parsed.value.extension);
  return isAheadFilename(filename) ? filename : null;
}

export function linkAheadAddress(
  holderUri: string | null,
  name: string,
  folders: readonly string[] = [],
): string | null {
  const trimmed = name.trim();
  const segments = folders.map((folder) => folder.trim());
  if (![...segments, trimmed].every((segment) => validateContextEntryName(segment).ok)) return null;
  const filename = linkedDocumentName(trimmed);
  if (!filename) return null;
  const holder = holderUri ? parseToolAddress(holderUri) : null;
  const location = holder && sourcePathOf(holder);
  const base = location?.path && isCreatableLinkScheme(location.scheme) ? location : null;
  const scheme = base?.scheme ?? "manuscript";
  const parent = base && !segments.length ? base.path.split("/").slice(0, -1) : segments;
  return aheadAddress(sourceAddress(scheme, [...parent, filename].join("/")).normalized, "link");
}
