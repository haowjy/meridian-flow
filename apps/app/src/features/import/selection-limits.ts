import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { IMPORT_ADMISSION, importFileCount, overFileBudget } from "@meridian/contracts";
import { formatBytes } from "@/lib/format-size";
import { type Selection, selectionTotals } from "./selection";

export function refusalOf(
  selection: Selection,
  source: "folder" | "files" | "drop",
): string | null {
  const totals = selectionTotals(selection, IMPORT_ADMISSION.fileBytes);
  if (totals.files === 0 && !selection.roots.some((root) => root.kind === "folder")) {
    if (source === "folder") return t`That folder has no files to import.`;
    if (source === "files") return t`Those files can't be imported.`;
    return t`There are no files to import here.`;
  }
  if (overFileBudget(totals.files, totals.unreadableFiles)) {
    const count = new Intl.NumberFormat(i18n.locale).format(
      importFileCount(totals.files, totals.unreadableFiles),
    );
    const limit = new Intl.NumberFormat(i18n.locale).format(IMPORT_ADMISSION.files);
    return t`That's ${count} files. Import up to ${limit} at a time.`;
  }
  if (totals.bytes > IMPORT_ADMISSION.totalBytes) {
    const size = formatBytes(totals.bytes);
    return t`That's ${size}. Import up to 2 GB at a time.`;
  }
  return null;
}
