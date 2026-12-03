import type { SnapshotNavNode } from "@meridian/contracts/outputs";
import { type ReactNode, useEffect, useState } from "react";
import { getPublicOutputItem } from "@/client/api/public-outputs-api";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { PublicMarkdown } from "./PublicMarkdown";
import { SnapshotNavTree } from "./SnapshotNavTree";

export function SnapshotFilesSheet({
  open,
  onOpenChange,
  title,
  slugOrToken,
  snapshotId,
  navTree,
  selectedItemKey: controlledItemKey,
  onSelectItemKey,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  slugOrToken: string;
  snapshotId: string;
  navTree: readonly SnapshotNavNode[];
  selectedItemKey?: string | null;
  onSelectItemKey?: (itemKey: string) => void;
}) {
  const [internalItemKey, setInternalItemKey] = useState<string | null>(null);
  const selectedItemKey = controlledItemKey !== undefined ? controlledItemKey : internalItemKey;
  const selectItem = onSelectItemKey ?? setInternalItemKey;

  const [docTitle, setDocTitle] = useState<string | null>(null);
  const [docMarkdown, setDocMarkdown] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedItemKey) {
      setDocTitle(null);
      setDocMarkdown(null);
      return;
    }
    const controller = new AbortController();
    void getPublicOutputItem(slugOrToken, selectedItemKey, {
      snapshotId,
      signal: controller.signal,
    })
      .then((res) => {
        setDocTitle(res.item.title);
        setDocMarkdown(res.item.markdown);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setDocTitle(null);
          setDocMarkdown(null);
        }
      });
    return () => controller.abort();
  }, [slugOrToken, selectedItemKey, snapshotId]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-80 gap-0 bg-chrome p-0 sm:max-w-md">
        <SheetHeader className="border-b border-border-subtle px-4 py-3">
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <SnapshotNavTree
            nodes={navTree}
            selectedItemKey={selectedItemKey}
            onSelectDocument={selectItem}
          />
          {docMarkdown !== null && selectedItemKey ? (
            <div className="border-t border-border-subtle bg-paper p-4">
              {docTitle ? (
                <h3 className="mb-3 text-base font-semibold text-foreground">{docTitle}</h3>
              ) : null}
              <PublicMarkdown
                markdown={docMarkdown}
                slugOrToken={slugOrToken}
                currentItemKey={selectedItemKey}
                onNavigateItem={selectItem}
              />
            </div>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
