import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, FileText, Folder, X } from "lucide-react";
import { useState } from "react";
import { useMountedTreeView } from "@/client/query/useSpaceMounts";
import { IconButton } from "@/components/ui/icon-button";
import { ListRow } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import type { TreeEntry, TreeView } from "@/core/project-tree/tree-view";
import { projectAddressHref } from "@/features/project/routing/project-address";
import { cn } from "@/lib/utils";

export function YourFilesPanel({
  personalSpaceId,
  onClose,
}: {
  personalSpaceId: string;
  onClose: () => void;
}) {
  const { tree, isComplete, isError } = useMountedTreeView({
    alias: PERSONAL_SPACE_ALIAS,
    targetSpaceId: personalSpaceId,
  });
  const entries = tree ? tree.children(tree.root.entryId) : [];
  return (
    <section
      aria-label={t`Your files`}
      className="flex h-full min-h-0 flex-col rounded-xl border border-page-edge bg-paper"
    >
      <div className="flex items-center gap-1 pt-2.5 pr-2 pl-3.5">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          <Trans>Your files</Trans>
        </h2>
        <IconButton label={t`Close Your files`} onClick={onClose}>
          <X />
        </IconButton>
      </div>
      <p className={cn("px-3.5 pb-2", role.rowSecondary)}>
        <Trans>With you in every Space</Trans>
      </p>
      <div className="app-scroll min-h-0 flex-1 px-1.5 pb-2">
        {tree ? (
          entries.length === 0 ? (
            <p className={cn("px-2", role.emptyLine)}>
              <Trans>Nothing here yet</Trans>
            </p>
          ) : (
            <EntryList tree={tree} entries={entries} personalSpaceId={personalSpaceId} depth={0} />
          )
        ) : isError ? (
          <p className={cn("px-2", role.emptyLine)} role="alert">
            <Trans>Your files couldn’t load.</Trans>
          </p>
        ) : !isComplete ? (
          <p className={cn("px-2", role.emptyLine)} role="status">
            <Trans>Loading…</Trans>
          </p>
        ) : null}
      </div>
    </section>
  );
}

function EntryList({
  tree,
  entries,
  personalSpaceId,
  depth,
}: {
  tree: TreeView;
  entries: readonly TreeEntry[];
  personalSpaceId: string;
  depth: number;
}) {
  return (
    <ul>
      {entries.map((entry) => (
        <li key={entry.entryId}>
          {entry.kind === "dir" ? (
            <FolderRow tree={tree} folder={entry} personalSpaceId={personalSpaceId} depth={depth} />
          ) : (
            <FileRow
              name={entry.name}
              suffix={entry.suffix}
              path={entry.path}
              personalSpaceId={personalSpaceId}
              depth={depth}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

function FolderRow({
  tree,
  folder,
  personalSpaceId,
  depth,
}: {
  tree: TreeView;
  folder: Extract<TreeEntry, { kind: "dir" }>;
  personalSpaceId: string;
  depth: number;
}) {
  const [open, setOpen] = useState(false);
  const children = tree.children(folder.entryId);
  return (
    <>
      <ListRow
        depth={depth}
        icon={Folder}
        title={folder.name}
        suffix={folder.suffix}
        meta={children.length > 0 ? String(children.length) : undefined}
        trailing={
          open ? (
            <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
          ) : (
            <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />
          )
        }
        controlProps={{ "aria-expanded": open }}
        onOpen={() => setOpen((value) => !value)}
      />
      {open ? (
        <EntryList
          tree={tree}
          entries={children}
          personalSpaceId={personalSpaceId}
          depth={depth + 1}
        />
      ) : null}
    </>
  );
}

function FileRow({
  name,
  suffix,
  path,
  personalSpaceId,
  depth,
}: {
  name: string;
  suffix: string | undefined;
  path: string;
  personalSpaceId: string;
  depth: number;
}) {
  const navigate = useNavigate();
  const href = projectAddressHref({
    projectId: personalSpaceId,
    destination: { kind: "document", scheme: "space", path },
  });
  return (
    <ListRow
      depth={depth}
      icon={FileText}
      title={name}
      suffix={suffix}
      href={href}
      onOpen={() => void navigate({ href })}
    />
  );
}
