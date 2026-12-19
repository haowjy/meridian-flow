import { classifyFiletype, filetypeForKnownPath } from "@meridian/contracts/protocol";
import type { LucideIcon } from "lucide-react";
import { FileCode, FileImage, FileText, FileType } from "lucide-react";
import type { TreeFile } from "@/core/project-tree/tree-view";

/**
 * The icon for a file's kind. A stored filetype wins over the name: a chapter `report.md` and a
 * plain text file `report` show the same title, and this is what tells them apart.
 */
export function fileKindIcon(
  file: TreeFile | { name: string; filetype?: string | null } | string,
): LucideIcon {
  if (typeof file !== "string" && "editable" in file) {
    if (file.editable) return file.schemaType === "code" ? FileCode : FileText;
    if (file.fileType === "image") return FileImage;
    if (file.fileType === "pdf") return FileType;
    return FileText;
  }

  const filetype =
    typeof file === "string"
      ? filetypeForKnownPath(file)
      : (file.filetype ?? filetypeForKnownPath(file.name));
  if (!filetype) return FileText;
  const classification = classifyFiletype(filetype);
  if (classification.kind === "tracked")
    return classification.schemaType === "code" ? FileCode : FileText;
  if (classification.kind === "binary" && filetype !== "pdf") return FileImage;
  if (filetype === "pdf") return FileType;
  return FileText;
}
