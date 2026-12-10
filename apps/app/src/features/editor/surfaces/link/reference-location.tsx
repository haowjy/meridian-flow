import { t } from "@lingui/core/macro";
import { hiddenEntry, PERSONAL_SPACE_ALIAS, parseToolAddress } from "@meridian/contracts/address";
import { sourcePathOf } from "@meridian/contracts/protocol";
import type { ReferenceMenuRow } from "@/core/completion";
import { areaOf, schemeLabel } from "@/features/project/context/context-schemes";

// Marks around the separator keep folders in reading order when their names are right-to-left.
const PATH_SEPARATOR = "\u200E / \u200E";

/**
 * The folders a writer sees above a row, outermost first: hidden folders such as `.context`
 * are left out (the note icon marks a note), and every area but the Space names itself.
 */
export function rowFolders(row: ReferenceMenuRow): readonly string[] {
  if (row.kind === "link-ahead" || row.kind === "folder-mention") return [];
  if (row.kind === "folder") {
    return row.action.writerPath.split("/").filter(Boolean).slice(0, -1);
  }
  const uri = row.kind === "file" ? row.action.reference.uri : null;
  const parsed = uri ? parseToolAddress(uri) : null;
  if (parsed?.mount.kind === "mount") {
    const folders = row.location.split("/").filter((name) => name && !hiddenEntry(name));
    const area = parsed.mount.alias === PERSONAL_SPACE_ALIAS ? t`Your files` : parsed.mount.alias;
    return [area, ...folders];
  }
  const location = parsed && sourcePathOf(parsed);
  if (!location) return row.location ? [row.location] : [];
  const { area, rest } = areaOf(location.scheme, row.location);
  const folders = rest.split("/").filter((name) => name && !hiddenEntry(name));
  return area === schemeLabel("space") ? folders : [area, ...folders];
}

/**
 * How many folders each row shows: the nearest one, and more only until rows with the same
 * name read differently.
 */
export function locationDepths(
  rows: readonly ReferenceMenuRow[],
  folders: readonly (readonly string[])[],
) {
  const depths = rows.map(() => 1);
  const byName = new Map<string, number[]>();
  rows.forEach((row, index) => {
    if (row.kind !== "file" && row.kind !== "folder") return;
    const name = `${row.kind}:${row.kind === "file" ? (row.alias ?? row.label) : row.label}${row.suffix ?? ""}`;
    byName.set(name, [...(byName.get(name) ?? []), index]);
  });
  for (const group of byName.values()) {
    while (group.length > 1) {
      const shown = group.map((index) => locationLabel(folders[index], depths[index]));
      const clashing = group.filter(
        (_, at) => shown.indexOf(shown[at]) !== at || shown.lastIndexOf(shown[at]) !== at,
      );
      const growing = clashing.filter((index) => depths[index] < folders[index].length);
      if (growing.length === 0) break;
      for (const index of growing) depths[index] += 1;
    }
  }
  return depths;
}

export function locationLabel(folders: readonly string[], depth: number): string {
  return folders.slice(-depth).join(PATH_SEPARATOR);
}

/** The highlighted row's whole location, cut from the start so the nearest folder stays. */
export function FullLocation({ folders }: { folders: readonly string[] }) {
  return (
    <span dir="rtl" className="block truncate">
      <bdi dir="ltr">{folders.join(PATH_SEPARATOR)}</bdi>
    </span>
  );
}
