import { t } from "@lingui/core/macro";
import type { CommandRecord } from "@meridian/command-driver";
import { Copy, LoaderCircle } from "lucide-react";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { useCommandDriver, useDriverSnapshot } from "@/client/commands/driver-context";
import { COPY_KIND, type CopyBody, copyLeftOut } from "@/client/query/copy-commands";
import { Button } from "@/components/ui/button";
import { ListRow } from "@/components/ui/list-row";
import type { TreeView } from "@/core/project-tree/tree-view";

const CopiesInTree = createContext<{
  byParent: ReadonlyMap<string, readonly CommandRecord[]>;
  notSent: boolean;
} | null>(null);

export function CopyRowsProvider({
  projectId,
  tree,
  children,
}: {
  projectId: string;
  tree: TreeView;
  children: ReactNode;
}) {
  const { records, notSent } = useDriverSnapshot();
  const byParent = useMemo(() => {
    const grouped = new Map<string, CommandRecord[]>();
    for (const record of records) {
      if (record.kind !== COPY_KIND || record.observed) continue;
      if (record.state === "done" && copyLeftOut(record).length === 0) continue;
      const { projectId: project, parentId, rootId } = record.body as CopyBody;
      if (project !== projectId) continue;
      const parent = tree.entry(parentId)?.kind === "dir" ? parentId : rootId;
      if (parent !== tree.root.entryId && !tree.entry(parent)) continue;
      const siblings = grouped.get(parent);
      if (siblings) siblings.push(record);
      else grouped.set(parent, [record]);
    }
    return grouped;
  }, [projectId, records, tree]);
  const value = useMemo(() => ({ byParent, notSent }), [byParent, notSent]);
  return <CopiesInTree.Provider value={value}>{children}</CopiesInTree.Provider>;
}

function refusalReason(record: CommandRecord): string | undefined {
  const code = record.outcome?.status === "never" ? record.outcome.code : undefined;
  if (code === "permission_denied") return t`No access`;
  const leftOut = copyLeftOut(record);
  const closed = ["work_archived", "work_deleted"];
  if (
    code === "work_missing" ||
    leftOut.some((one) => one.rule === "returned" && closed.includes(one.why))
  )
    return t`Work closed`;
  if (leftOut.some((one) => one.rule === "left_out" && one.why === "would_loop"))
    return t`Folder into itself`;
}

export function useCopyRowsByParent() {
  return useContext(CopiesInTree);
}

export function CopyRowItem({
  record,
  depth,
  notSent,
}: {
  record: CommandRecord;
  depth: number;
  notSent: boolean;
}) {
  const driver = useCommandDriver();
  const { names } = record.body as CopyBody;
  const failed = record.state !== "sending";
  const reason = failed ? refusalReason(record) : undefined;
  return (
    <ListRow
      depth={depth}
      title={names.join(", ")}
      icon={failed ? Copy : LoaderCircle}
      disabled
      detail={
        <span role="status">
          {failed ? t`Couldn't copy` : t`Copying…`}
          {reason ? <> ({reason})</> : null}
        </span>
      }
      actions={
        failed || (record.sent && notSent) ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (failed) void driver?.dismiss(record.id);
              else driver?.nudge(record.id);
            }}
          >
            {failed ? t`Dismiss` : t`Retry`}
          </Button>
        ) : undefined
      }
    />
  );
}

export function CopyRows({ parentId, depth }: { parentId: string; depth: number }) {
  const copies = useContext(CopiesInTree);
  return copies?.byParent
    .get(parentId)
    ?.map((record) => (
      <CopyRowItem key={record.id} record={record} depth={depth} notSent={copies.notSent} />
    ));
}
