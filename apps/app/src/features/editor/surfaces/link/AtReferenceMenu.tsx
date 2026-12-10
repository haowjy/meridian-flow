import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { classifyDocumentKind, hiddenEntry, parseToolAddress } from "@meridian/contracts/address";
import { sourcePathOf } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import { ChevronLeft, FilePlus2, FileText, Folder, Image, StickyNote } from "lucide-react";
import { useMemo, useSyncExternalStore } from "react";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { EntryName } from "@/components/ui/entry-name";
import { ListLine } from "@/components/ui/list-row";
import {
  closedSuggestionMenu,
  type ReferenceBrowserMeta,
  type ReferenceMenuRow,
  type ReferenceRow,
} from "@/core/completion";
import { getAtReferenceMenu } from "@/core/editor/extensions/at-reference";
import { areaOf, schemeLabel } from "@/features/project/context/context-schemes";
import { SuggestionMenu } from "../../chrome";

const NO_SUBSCRIPTION = () => () => {};
const closed = () => closedSuggestionMenu<ReferenceMenuRow, ReferenceBrowserMeta>();
export function AtReferenceMenu({ editor }: { editor: Editor }) {
  const menu = getAtReferenceMenu(editor);
  return (
    <ReferenceSuggestionMenu
      editor={editor}
      menu={menu}
      ownerId="at-reference-menu"
      typingElement={editor.view.dom}
    />
  );
}

export function ReferenceSuggestionMenu({
  editor,
  menu,
  ownerId,
  typingElement,
}: {
  editor: Editor;
  menu: ReturnType<typeof getAtReferenceMenu>;
  ownerId: string;
  typingElement: HTMLElement;
}) {
  const snapshot = useSyncExternalStore(
    menu?.subscribe ?? NO_SUBSCRIPTION,
    () => menu?.snapshot() ?? closed(),
    closed,
  );
  const containerLabel =
    snapshot.meta?.containerLabel ??
    (snapshot.meta?.containerScheme ? schemeLabel(snapshot.meta.containerScheme) : null);
  const query = snapshot.query.trim();
  // Inside an open folder every row is in it; naming it again on each row says nothing.
  const browsing = snapshot.meta?.inFolder ?? false;
  const locations = useMemo(
    () => snapshot.items.map((row) => (browsing ? [] : rowFolders(row))),
    [snapshot.items, browsing],
  );
  const depths = useMemo(
    () => locationDepths(snapshot.items, locations),
    [snapshot.items, locations],
  );
  if (!menu) return null;
  return (
    <SuggestionMenu
      editor={editor}
      typingElement={typingElement}
      id={ownerId}
      open={snapshot.open}
      label={snapshot.label}
      anchorRect={snapshot.anchorRect}
      activeIndex={snapshot.activeIndex}
      onActivate={(index) => menu.setActiveIndex(index)}
      onChoose={(index) => menu.choose(index)}
      onDismiss={menu.dismiss}
      className="max-w-96"
      header={
        snapshot.meta?.onBack ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            onMouseDown={(event) => event.preventDefault()}
            onClick={snapshot.meta.onBack}
          >
            <ChevronLeft aria-hidden />
            <Trans>Back</Trans>
          </Button>
        ) : undefined
      }
      empty={
        snapshot.meta?.loadFailed ? (
          <InlineErrorRow message={<Trans>Couldn't load references.</Trans>} />
        ) : (
          <ListLine density="menu" iconSlot status>
            {snapshot.meta?.incomplete ? (
              <Trans>Loading references…</Trans>
            ) : containerLabel ? (
              <Trans>No files in {containerLabel}.</Trans>
            ) : query ? (
              <Trans>No files match “{query}”.</Trans>
            ) : (
              <Trans>No files yet.</Trans>
            )}
          </ListLine>
        )
      }
      rows={snapshot.items.map((row, index) => ({
        key: row.rowId,
        note:
          index === snapshot.activeIndex && locations[index].length > 1 ? (
            <FullLocation folders={locations[index]} />
          ) : (
            locationLabel(locations[index], depths[index])
          ),
        opens: row.kind !== "link-ahead" && row.kind !== "folder-mention" && row.kind !== "file",
        before:
          row.kind === "link-ahead" && index > 0 ? (
            <div className="my-1 border-border-subtle border-t" />
          ) : undefined,
        content:
          row.kind === "link-ahead" ? (
            <>
              <FilePlus2 aria-hidden />
              <span className="truncate">{t`Link to “${row.label}” (doesn't exist yet)`}</span>
            </>
          ) : row.kind === "folder-mention" ? (
            <>
              <Folder aria-hidden />
              <span className="truncate">{t`Mention ${row.label}`}</span>
            </>
          ) : (
            <>
              <ReferenceIcon row={row} />
              {row.kind === "file" && row.alias ? (
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className="min-w-0 shrink truncate">{row.alias}</span>
                  <span className="min-w-0 max-w-[50%] shrink-0 text-muted-foreground">
                    <EntryName name={row.label} suffix={row.suffix} truncate />
                  </span>
                </span>
              ) : (
                <span className="min-w-0 truncate">
                  <EntryName name={row.label} suffix={row.suffix} truncate />
                </span>
              )}
            </>
          ),
      }))}
    />
  );
}

/**
 * The folders a writer sees above a row, outermost first: hidden folders such as `.context`
 * are left out (the note icon marks a note), and every area but the Space names itself.
 */
function rowFolders(row: ReferenceMenuRow): readonly string[] {
  if (row.kind === "link-ahead" || row.kind === "folder-mention") return [];
  if (row.kind === "folder") {
    return row.action.writerPath.split("/").filter(Boolean).slice(0, -1);
  }
  const uri = row.kind === "file" ? row.action.reference.uri : null;
  const parsed = uri ? parseToolAddress(uri) : null;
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
function locationDepths(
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

function locationLabel(folders: readonly string[], depth: number): string {
  return folders.slice(-depth).join(PATH_SEPARATOR);
}

// Marks around the separator keep folders in reading order when their names are right-to-left.
const PATH_SEPARATOR = "\u200E / \u200E";

/** The highlighted row's whole location, cut from the start so the nearest folder stays. */
function FullLocation({ folders }: { folders: readonly string[] }) {
  return (
    <span dir="rtl" className="block truncate">
      <bdi dir="ltr">{folders.join(PATH_SEPARATOR)}</bdi>
    </span>
  );
}

function ReferenceIcon({ row }: { row: Exclude<ReferenceRow, { kind: "folder-mention" }> }) {
  if (row.kind === "file") {
    if (row.fileKind === "asset") return <Image aria-hidden />;
    const path = parseToolAddress(row.action.reference.uri)?.path ?? "";
    return classifyDocumentKind(path) === "note" ? (
      <StickyNote aria-hidden />
    ) : (
      <FileText aria-hidden />
    );
  }
  return <Folder aria-hidden />;
}
