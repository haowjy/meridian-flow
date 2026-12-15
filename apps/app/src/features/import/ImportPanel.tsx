import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { entryNeedsLook, type ImportEntryStatus } from "@meridian/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Files, Folder, type LucideIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { useProjectTreeView } from "@/client/query/useProjectTree";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import {
  dropdownGroupLabelClass,
  dropdownPageClass,
  dropdownRowVariants,
} from "@/components/ui/dropdown-presentation";
import { PhoneSheet } from "@/components/ui/phone-shell";
import { Progress } from "@/components/ui/progress";
import { projectAddressHref } from "@/features/project/routing/project-address";
import { cn } from "@/lib/utils";
import { type PickKind, useOptionalImports } from "./ImportProvider";
import type { TrackedImport } from "./import-coordinator";
import { type ImportStatus, importPresentation, importScheme } from "./import-presentation";
import { pickedFolderInfo, readDirectoryHandle, readPicked } from "./read-picked";
import { problemSentences } from "./reason-copy";
import { canPickFolders, hasDirectoryPicker, PickInputs, pickDirectory } from "./SelectionPicker";

export function importLabel(status: ImportStatus | null): string {
  if (status === "running") return t`Import, in progress`;
  if (status === "needs-writer") return t`Import, needs your attention`;
  return t`Import…`;
}

function ImportCard({
  item,
  touch,
  onClose,
}: {
  item: TrackedImport;
  touch: boolean;
  onClose: () => void;
}) {
  const coordinator = useOptionalImports()?.coordinator;
  const { importId, summary, local, detail } = item;
  const folder = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const scheme = importScheme(summary);
  const { tree } = useProjectTreeView(summary.projectId, scheme, {});
  if (!coordinator) return null;
  const presentation = importPresentation(summary, local);
  const { state, title, progress } = presentation;
  const pick = () => {
    if (summary.label.kind !== "files" && hasDirectoryPicker()) {
      void pickDirectory().then(
        async (handle) => {
          if (!handle) return;
          const selection = await readDirectoryHandle(handle);
          await coordinator.continue(importId, selection);
        },
        (error) => {
          notifyFailure({
            key: "import-pick",
            title: t`Couldn't import`,
            detail: error,
          });
        },
      );
      return;
    }
    (summary.label.kind === "files" ? files : folder).current?.click();
  };
  const button = (label: string, run: () => void, primary = false) => (
    <Button
      key={label}
      size="sm"
      variant={primary ? "default" : "ghost"}
      disabled={local.busy}
      onClick={run}
    >
      {label}
    </Button>
  );
  const retry = () => void coordinator.retry(importId);
  const show = () => {
    const file = [...problems, ...(detail?.entries ?? [])]
      .map((entry) => tree?.findDocument(entry.documentId))
      .find(Boolean);
    void navigate({
      to: projectAddressHref({
        projectId: summary.projectId,
        destination: file
          ? { kind: "document", scheme, path: file.path.replace(/^\/+/, "") }
          : { kind: "editor" },
      }),
    });
    onClose();
  };
  const actions =
    state === "stop" ? (
      <>
        {button(t`Keep going`, () => coordinator.askStop(importId, false))}
        {button(t`Stop and discard`, () => void coordinator.stop(importId), true)}
      </>
    ) : state === "done" || state === "needs-look" ? (
      button(t`Show`, show, true)
    ) : state === "expired" ? null : (
      <>
        {local.stopLost ? null : button(t`Stop`, () => coordinator.askStop(importId, true))}
        {state === "paused" || state === "wrong-root" ? (
          button(t`Continue…`, pick, true)
        ) : state === "missing" ? (
          <>
            {button(t`Pick again`, pick)}
            {button(t`Import without them`, () => void coordinator.withoutMissing(importId), true)}
          </>
        ) : state === "stalled" || state === "upload-failed" || state === "failed" ? (
          button(t`Retry`, retry, true)
        ) : null}
      </>
    );
  const rootName = (rootId: ImportEntryStatus["rootId"]) =>
    detail?.roots.find((root) => root.rootId === rootId)?.name;
  const problems = detail?.entries.filter(entryNeedsLook) ?? [];
  const skipped =
    detail?.entries
      .filter((entry) => entry.state === "skipped" && !problems.includes(entry))
      .map((entry) => entry.path || rootName(entry.rootId)) ?? [];
  return (
    <li className="px-3 py-2.5">
      <div className="break-words text-sm font-medium text-foreground">{title}</div>
      {presentation.detail ? (
        <div className="mt-0.5 text-xs text-muted-foreground">{presentation.detail}</div>
      ) : null}
      {progress === undefined ? null : progress === "indeterminate" ? (
        <Progress indeterminate label={title} className="mt-2 h-1" />
      ) : (
        <Progress value={progress} label={title} className="mt-2 h-1" />
      )}
      <div className="mt-2 space-y-2 text-xs text-muted-foreground empty:hidden">
        {presentation.fallback ? <p>{presentation.fallback}</p> : null}
        {local.commentsHidden && state !== "stop" && state !== "expired" ? (
          <p>
            <Trans>
              This browser's folder picker hides .comments/ folders. Drag and drop the folder to
              include comments.
            </Trans>
          </p>
        ) : null}
        {local.stopLost ? (
          <p>
            <Trans>Already finished</Trans>
          </p>
        ) : null}
        {local.error ? (
          <InlineErrorRow
            message={local.error}
            className="p-0"
            onRetry={
              local.stopLost || (summary.state === "finished" && detail?.state !== "finished")
                ? () => void coordinator.loadDetail(importId)
                : undefined
            }
          />
        ) : null}
        {local.failedFiles?.length ? (
          <ul className="max-h-48 space-y-1.5 overflow-y-auto">
            {local.failedFiles.map((file) => (
              <li key={file.entryId}>
                <InlineErrorRow
                  className="p-0"
                  message={
                    <>
                      <span className="block break-words font-medium text-foreground">
                        {file.path}
                      </span>
                      <span className="text-muted-foreground">{file.message}</span>
                    </>
                  }
                />
              </li>
            ))}
          </ul>
        ) : null}
        {state === "needs-look" ? (
          <details>
            <summary className="focus-ring cursor-pointer rounded-sm text-foreground">
              <Trans>See files</Trans>
            </summary>
            <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto">
              {problems.map((entry) => (
                <li key={entry.entryId}>
                  <span className="block break-words text-foreground">
                    {entry.path || rootName(entry.rootId)}
                  </span>
                  {problemSentences(entry).join(" ")}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {skipped.length ? (
          <p className="break-words">
            <Trans>Not imported: {skipped.join(", ")}</Trans>
          </p>
        ) : null}
      </div>
      {actions ? (
        <div
          className={cn(
            "mt-2 flex flex-wrap justify-end gap-2",
            touch && "[&_[data-slot=button]]:min-h-11",
          )}
        >
          {actions}
        </div>
      ) : null}
      <PickInputs
        folderRef={folder}
        filesRef={files}
        onPick={(picked) => {
          const info = summary.label.kind === "files" ? null : pickedFolderInfo(picked);
          const commentsHidden =
            info?.isFolder && !hasDirectoryPicker() && !info.hasComments
              ? info.isExport || summary.label.kind === "export"
                ? "export"
                : "folder"
              : undefined;
          void readPicked(picked).then((selection) =>
            coordinator.continue(
              importId,
              selection,
              commentsHidden ? { commentsHidden } : undefined,
            ),
          );
        }}
      />
    </li>
  );
}

export function ImportPanelBody({
  items,
  touch = false,
  onPick,
  onClose,
}: {
  items: readonly TrackedImport[];
  touch?: boolean;
  onPick: (kind: PickKind) => void;
  onClose: () => void;
}) {
  const pickRow = (kind: PickKind, Icon: LucideIcon, label: ReactNode) => (
    <button type="button" className={dropdownRowVariants()} onClick={() => onPick(kind)}>
      <Icon className="text-muted-foreground" aria-hidden />
      {label}
    </button>
  );
  return (
    <>
      {items.length > 0 ? (
        <ul className="min-h-0 divide-y divide-border-subtle overflow-y-auto overscroll-contain">
          {items.map((item) => (
            <ImportCard key={item.importId} item={item} touch={touch} onClose={onClose} />
          ))}
        </ul>
      ) : null}
      <div
        className={cn(
          "flex shrink-0 flex-col",
          dropdownPageClass,
          items.length > 0 && "border-t border-border-subtle",
        )}
      >
        {items.length > 0 ? (
          <p className={dropdownGroupLabelClass}>
            <Trans>Import another</Trans>
          </p>
        ) : null}
        {canPickFolders() ? pickRow("folder", Folder, <Trans>Folder…</Trans>) : null}
        {pickRow("files", Files, <Trans>Files…</Trans>)}
        {canPickFolders() && !hasDirectoryPicker() ? (
          <p className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
            <Trans>
              This browser's folder picker hides .comments/ folders. Drag and drop a folder to
              include comments.
            </Trans>
          </p>
        ) : null}
      </div>
    </>
  );
}

export function ImportSheet({
  items,
  open,
  onOpenChange,
  onPick,
}: {
  items: readonly TrackedImport[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (kind: PickKind) => void;
}) {
  return (
    <PhoneSheet
      open={open}
      onOpenChange={onOpenChange}
      title={<Trans>Imports</Trans>}
      description={<Trans>Your imports in this space</Trans>}
      closeLabel={t`Close`}
    >
      <ImportPanelBody items={items} touch onPick={onPick} onClose={() => onOpenChange(false)} />
    </PhoneSheet>
  );
}
