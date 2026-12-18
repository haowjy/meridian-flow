import { plural, t } from "@lingui/core/macro";
import { PROJECT_TEMPLATES, type ProjectTemplate } from "@meridian/contracts/projects";
import { FileText, Folder, UploadCloud, X } from "lucide-react";
import { type DragEvent, useId, useRef, useState } from "react";
import { waitForProjectCreation } from "@/client/query/project-commands";
import { notifyFailure } from "@/components/app/failure-toast";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import type { ImportDestination } from "@/features/import/destination";
import type { ImportCoordinator, SelectionRead } from "@/features/import/import-coordinator";
import { readDropped } from "@/features/import/read-dropped";
import {
  hasExportMarker,
  pickedFolder,
  readDirectoryHandle,
  readPicked,
} from "@/features/import/read-picked";
import {
  canPickFolders,
  hasDirectoryPicker,
  PickInputs,
  pickDirectory,
} from "@/features/import/SelectionPicker";
import { refusalOf } from "@/features/import/selection-limits";
import { captureDrop } from "@/lib/dropped-items";
import { cn } from "@/lib/utils";

export type StagedUploadItem =
  | {
      id: string;
      kind: "file";
      label: string;
      file: File;
    }
  | {
      id: string;
      kind: "batch";
      label: string;
      pickKind: "folder" | "drop";
      rootName?: string;
      commentsHidden?: boolean;
      read: SelectionRead;
    };

function onboardingImportDestination(template: ProjectTemplate): ImportDestination {
  const hasManuscript = (PROJECT_TEMPLATES[template].folders as readonly string[]).includes(
    "manuscript",
  );
  if (hasManuscript) {
    return {
      scheme: "space",
      path: "/manuscript",
      uri: "manuscript",
      name: "manuscript",
      folderId: null,
    };
  }
  return {
    scheme: "space",
    path: "/",
    uri: ".",
    name: "Space",
    folderId: null,
  };
}

export async function startStagedOnboardingImports(
  coordinator: ImportCoordinator,
  projectId: string,
  template: ProjectTemplate,
  items: readonly StagedUploadItem[],
): Promise<void> {
  if (items.length === 0) return;
  try {
    await waitForProjectCreation(projectId);
  } catch {
    return;
  }
  const destination = onboardingImportDestination(template);
  const files = items
    .filter((item): item is Extract<StagedUploadItem, { kind: "file" }> => item.kind === "file")
    .map((item) => item.file);
  if (files.length > 0) {
    coordinator.begin(projectId, destination, t`your files`, async () => {
      const selection = await readPicked(files);
      const refusal = refusalOf(selection, "files");
      if (refusal) throw new Error(refusal);
      return selection;
    });
  }
  for (const item of items) {
    if (item.kind !== "batch") continue;
    coordinator.begin(
      projectId,
      destination,
      item.label,
      async (options) => {
        const selection = await item.read(options);
        const refusal = refusalOf(selection, item.pickKind);
        if (refusal) throw new Error(refusal);
        return selection;
      },
      item.rootName,
      item.commentsHidden ? { commentsHidden: true } : undefined,
    );
  }
}

export function WelcomeUploadCard({
  items,
  onAddItems,
  onRemoveItem,
  onContinue,
}: {
  items: readonly StagedUploadItem[];
  onAddItems: (added: readonly StagedUploadItem[]) => void;
  onRemoveItem: (id: string) => void;
  onContinue: () => void;
}) {
  const titleId = useId();
  const folderRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const pickKindRef = useRef<"files" | "folder">("files");
  const [dragging, setDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const folderPickerAvailable = canPickFolders();

  const pickFiles = () => {
    pickKindRef.current = "files";
    filesRef.current?.click();
  };

  const pickFolder = () => {
    if (hasDirectoryPicker()) {
      void pickDirectory().then(async (handle) => {
        if (!handle) return;
        const isExport = await hasExportMarker(handle);
        onAddItems([
          {
            id: crypto.randomUUID(),
            kind: "batch",
            label: handle.name,
            pickKind: "folder",
            rootName: isExport ? undefined : handle.name,
            read: (options) => readDirectoryHandle(handle, options),
          },
        ]);
      });
      return;
    }
    pickKindRef.current = "folder";
    folderRef.current?.click();
  };

  const handlePicked = (picked: File[]) => {
    if (pickKindRef.current === "folder") {
      const folder = pickedFolder(picked);
      onAddItems([
        {
          id: crypto.randomUUID(),
          kind: "batch",
          label: folder?.name ?? t`your files`,
          pickKind: "folder",
          rootName: folder && !folder.isExport ? folder.name : undefined,
          commentsHidden: Boolean(folder?.isExport && !folder.hasComments),
          read: () => readPicked(picked),
        },
      ]);
      return;
    }
    onAddItems(
      picked.map((file) => ({
        id: crypto.randomUUID(),
        kind: "file" as const,
        label: file.name,
        file,
      })),
    );
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    const dropped = captureDrop(event.dataTransfer);
    const hasDirectory = dropped.entries.some((entry) => entry?.isDirectory);
    if (!hasDirectory && dropped.files.length > 0) {
      onAddItems(
        dropped.files.map((file) => ({
          id: crypto.randomUUID(),
          kind: "file" as const,
          label: file.name,
          file,
        })),
      );
      return;
    }
    if (dropped.entries.length === 0 && dropped.files.length === 0) {
      notifyFailure({ key: "welcome-drop-empty", title: t`Can't drop here` });
      return;
    }
    const singleDir =
      dropped.entries.length === 1 && dropped.entries[0]?.isDirectory
        ? dropped.entries[0].name
        : undefined;
    onAddItems([
      {
        id: crypto.randomUUID(),
        kind: "batch",
        label: singleDir ?? t`Dropped files`,
        pickKind: "drop",
        rootName: singleDir,
        read: (options) => readDropped(dropped, options),
      },
    ]);
  };

  return (
    <section
      aria-labelledby={titleId}
      data-welcome-upload=""
      className="flex flex-col gap-[var(--chat-space-block)] rounded-xl border border-border bg-card px-[var(--chat-card-pad-x)] py-[var(--chat-card-pad-y)]"
    >
      <h2 id={titleId} className="px-[var(--chat-space-inline)] text-prose font-medium text-pretty">
        {t`Bring in what you have so far`}
      </h2>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: drop target wraps accessible file and folder picker buttons */}
      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        data-dragging={dragging ? "" : undefined}
        className={cn(
          "flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center transition-colors",
          dragging ? "border-focus bg-ink-fill" : "border-border bg-background",
        )}
      >
        <UploadCloud className="size-5 text-muted-foreground" aria-hidden />
        <p className="text-sm text-foreground">{t`Drop files or folders here`}</p>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" onClick={pickFiles}>
            {t`Choose files`}
          </Button>
          {folderPickerAvailable ? (
            <Button type="button" variant="quiet" size="sm" onClick={pickFolder}>
              {t`Choose folder`}
            </Button>
          ) : null}
        </div>
      </div>

      {items.length > 0 ? (
        <ul
          className="flex flex-col gap-[var(--chat-space-inline)]"
          aria-label={t`Files to bring in`}
        >
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-2 rounded-lg border border-border-subtle bg-background px-[var(--chat-space-block)] py-1.5 text-sm"
            >
              {item.kind === "batch" ? (
                <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="min-w-0 flex-1 truncate text-foreground">{item.label}</span>
              <IconButton
                type="button"
                variant="ghost"
                size="xs"
                label={t`Remove ${item.label}`}
                onClick={() => onRemoveItem(item.id)}
              >
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-[var(--chat-space-block)] gap-y-[var(--chat-space-inline)]">
        {items.length === 0 ? (
          <Button type="button" variant="quiet" size="sm" onClick={onContinue}>
            {t`Skip`}
          </Button>
        ) : (
          <span className="px-[var(--chat-space-inline)] text-xs text-muted-foreground">
            {plural(items.length, { one: "# item ready", other: "# items ready" })}
          </span>
        )}
        <div className="ml-auto">
          <Button type="button" size="sm" onClick={onContinue}>
            {t`Continue`}
          </Button>
        </div>
      </div>

      <PickInputs folderRef={folderRef} filesRef={filesRef} onPick={handlePicked} />
    </section>
  );
}
