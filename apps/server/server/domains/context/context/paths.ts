import { renderFilename } from "@meridian/contracts/protocol";

export function joinPath(base: string, ...segments: readonly string[]): string {
  if (segments.length === 0) return base;
  const suffix = segments.join("/");
  return base ? `${base.replace(/\/$/, "")}/${suffix}` : suffix;
}

export function splitPath(path: string): { dir: string[]; filename: string } {
  const segments = path.split("/").filter(Boolean);
  const filename = segments.pop() ?? "";
  return { dir: segments, filename };
}

export function exportFilename(name: string, extension: string, fileType: string): string {
  return renderFilename(name, extension || (fileType === "markdown" ? "md" : ""));
}
