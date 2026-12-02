import { t } from "@lingui/core/macro";
import type { SnapshotNavNode } from "@meridian/contracts/outputs";
import { ChevronDown, ChevronRight, FileText, Folder, FolderSymlink, Image } from "lucide-react";
import { useState } from "react";
import { ListRow } from "@/components/ui/list-row";
import { cn } from "@/lib/utils";

export function SnapshotNavTree({
  nodes,
  selectedItemKey,
  onSelectDocument,
  showAssets = false,
  onSelectAsset,
}: {
  nodes: readonly SnapshotNavNode[];
  selectedItemKey: string | null;
  onSelectDocument: (itemKey: string) => void;
  showAssets?: boolean;
  onSelectAsset?: (itemKey: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const renderNodes = (list: readonly SnapshotNavNode[], depth: number, prefix: string) =>
    list.map((node) => {
      const path = `${prefix}/${node.segment}`;
      if ("children" in node) {
        const isCollapsed = collapsed.has(path);
        const FolderIcon = node.kind === "mount" ? FolderSymlink : Folder;
        return (
          <div key={path}>
            <ListRow
              depth={depth}
              leading={
                <span className="flex items-center gap-1 text-muted-foreground">
                  {isCollapsed ? (
                    <ChevronRight className="size-3.5" aria-hidden />
                  ) : (
                    <ChevronDown className="size-3.5" aria-hidden />
                  )}
                  <FolderIcon className="size-3.5" aria-hidden />
                </span>
              }
              title={node.title}
              onOpen={() => toggle(path)}
              controlProps={{
                "aria-expanded": !isCollapsed,
              }}
            />
            {!isCollapsed ? renderNodes(node.children, depth + 1, path) : null}
          </div>
        );
      }

      if (node.kind === "asset") {
        if (!showAssets) return null;
        return (
          <ListRow
            key={node.itemKey}
            depth={depth}
            icon={Image}
            title={node.title}
            current={selectedItemKey === node.itemKey ? "page" : false}
            onOpen={onSelectAsset ? () => onSelectAsset(node.itemKey) : undefined}
          />
        );
      }

      return (
        <ListRow
          key={node.itemKey}
          depth={depth}
          icon={FileText}
          title={node.title}
          current={selectedItemKey === node.itemKey ? "page" : false}
          onOpen={() => onSelectDocument(node.itemKey)}
        />
      );
    });

  return (
    <nav aria-label={t`Contents`} className={cn("flex flex-col gap-0.5 p-2")}>
      {renderNodes(nodes, 0, "")}
    </nav>
  );
}
