import { splitExtension } from "@meridian/contracts/protocol";

export type FileBadgeTone = "pdf" | "docx" | "default";

export function fileTypeLabel(name: string, mimeType: string): string {
  const [kind, subtype = ""] = mimeType.split("/");
  const extension = name.includes(".") ? name.split(".").pop() : undefined;
  const format = (extension || subtype.replace(/^x-|\+.*$/g, "")).toUpperCase();
  if (!format || mimeType === "application/octet-stream") return extension?.toUpperCase() ?? "";
  return kind === "image" ? `${format} image` : format;
}

export function fileBadge(
  name: string,
  fileType?: string | null,
): { label: string; tone: FileBadgeTone } {
  const ext = splitExtension(name).extension.replace(/^\./, "").toUpperCase();
  const short =
    fileType === "pdf"
      ? "PDF"
      : fileType === "docx"
        ? "DOCX"
        : ext && ext.length <= 4
          ? ext
          : fileType && fileType !== "binary" && fileType !== "unknown" && fileType.length <= 4
            ? fileType.toUpperCase()
            : "FILE";
  return {
    label: short,
    tone: short === "PDF" ? "pdf" : short === "DOCX" ? "docx" : "default",
  };
}
