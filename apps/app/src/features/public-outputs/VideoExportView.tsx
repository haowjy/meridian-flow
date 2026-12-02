import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { PublicOutput, PublicOutputItem } from "@meridian/contracts/outputs";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import {
  getPublicOutputItem,
  publicOutputAssetUrl,
  publicOutputBundleUrl,
} from "@/client/api/public-outputs-api";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { ListLine } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { findNavNodeByItemKey, firstDocumentKey } from "./nav-tree";
import { PublicMarkdown } from "./PublicMarkdown";
import { SnapshotNavTree } from "./SnapshotNavTree";

export function VideoExportView({
  slugOrToken,
  publicOutput,
  selectedItemKey,
  onSelectItem,
  mobileNavOpen,
  onMobileNavOpenChange,
}: {
  slugOrToken: string;
  publicOutput: PublicOutput;
  selectedItemKey: string | null;
  onSelectItem: (itemKey: string) => void;
  mobileNavOpen: boolean;
  onMobileNavOpenChange: (open: boolean) => void;
}) {
  const activeKey = selectedItemKey ?? firstDocumentKey(publicOutput.snapshot.navTree);
  const activeNode = activeKey
    ? findNavNodeByItemKey(publicOutput.snapshot.navTree, activeKey)
    : null;
  const isAsset = activeNode?.kind === "asset";

  const [itemData, setItemData] = useState<PublicOutputItem["item"] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);

  useEffect(() => {
    if (!activeKey || isAsset) {
      setItemData(null);
      setLoading(false);
      setError(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    void getPublicOutputItem(slugOrToken, activeKey, {
      snapshotId: publicOutput.snapshot.id,
      signal: controller.signal,
    })
      .then((res) => setItemData(res.item))
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [slugOrToken, activeKey, isAsset, publicOutput.snapshot.id, reloadSeq]);

  const handleSelect = (itemKey: string) => {
    onSelectItem(itemKey);
    onMobileNavOpenChange(false);
  };

  const navContent = (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="px-3.5 pt-3 pb-1">
        <span className={role.groupLabel}>
          <Trans>Bundle files</Trans>
        </span>
      </div>
      <SnapshotNavTree
        nodes={publicOutput.snapshot.navTree}
        selectedItemKey={activeKey}
        onSelectDocument={handleSelect}
        showAssets
        onSelectAsset={handleSelect}
      />
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="hidden w-64 shrink-0 border-r border-border-subtle bg-chrome lg:block">
        {navContent}
      </aside>

      <Sheet open={mobileNavOpen} onOpenChange={onMobileNavOpenChange}>
        <SheetContent side="left" className="w-72 gap-0 bg-chrome p-0">
          <SheetHeader className="border-b border-border-subtle px-4 py-3">
            <SheetTitle>{publicOutput.output.title}</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">{navContent}</div>
        </SheetContent>
      </Sheet>

      <div className="min-h-0 flex-1 overflow-y-auto bg-paper">
        <div className="mx-auto flex max-w-[68ch] flex-col gap-6 px-5 py-8 sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border-subtle bg-background p-4">
            <div className="flex min-w-0 flex-col gap-1">
              <h1 className={role.sectionHeading}>{publicOutput.output.title}</h1>
              {publicOutput.output.description ? (
                <p className="text-sm text-muted-foreground">{publicOutput.output.description}</p>
              ) : null}
            </div>
            <Button asChild size="sm">
              <a href={publicOutputBundleUrl(slugOrToken)} download referrerPolicy="no-referrer">
                <Download className="size-3.5" aria-hidden />
                <Trans>Download bundle (.zip)</Trans>
              </a>
            </Button>
          </div>

          {!activeKey ? (
            <ListLine>
              <Trans>Select a file to preview.</Trans>
            </ListLine>
          ) : isAsset && activeNode ? (
            <div className="flex flex-col gap-3">
              <h2 className="text-lg font-semibold text-foreground">{activeNode.title}</h2>
              <a
                href={publicOutputAssetUrl(slugOrToken, activeKey, publicOutput.snapshot.id)}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                className="text-sm text-jade-text underline-offset-2 hover:underline"
              >
                <Trans>Open asset</Trans>
              </a>
            </div>
          ) : error ? (
            <InlineErrorRow
              message={t`Couldn't load file.`}
              onRetry={() => setReloadSeq((n) => n + 1)}
            />
          ) : loading && !itemData ? (
            <ListLine status>
              <Trans>Loading…</Trans>
            </ListLine>
          ) : itemData ? (
            <article>
              <h2 className="mb-4 text-xl font-semibold tracking-tight text-foreground">
                {itemData.title}
              </h2>
              <PublicMarkdown
                markdown={itemData.markdown}
                slugOrToken={slugOrToken}
                currentItemKey={itemData.itemKey}
                onNavigateItem={handleSelect}
              />
            </article>
          ) : null}
        </div>
      </div>
    </div>
  );
}
