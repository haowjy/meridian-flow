import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { classifyDocumentKind, parseToolAddress } from "@meridian/contracts/address";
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
import { schemeLabel } from "@/features/project/context/context-schemes";
import { SuggestionMenu } from "../../chrome";
import { FullLocation, locationDepths, locationLabel, rowFolders } from "./reference-location";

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
