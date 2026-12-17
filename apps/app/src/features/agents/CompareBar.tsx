import { t } from "@lingui/core/macro";
import { FilePen, Package, X } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { ToolbarDivider } from "@/components/ui/toolbar-divider";
import { ReviewSideHeader } from "@/features/draft-review/ReviewSideHeader";
import { ReviewStepper } from "@/features/draft-review/ReviewStepper";
import { useCompareMode, useReviewRows } from "@/features/draft-review/review-mode";
import {
  DocumentBottomDockPortal,
  DocumentSubheaderPortal,
} from "@/features/editor/document-state-slot";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import type { AgentFileRef } from "./agent-compare";
import { PackageRevertAction, usePackageReverts } from "./PackageRevertAction";
import { packageFolderOf } from "./package-reference";

/** The dock of an Agent file compared with its original or its last Save. */
export function CompareBar({
  projectId,
  documentId,
  file,
  surface,
  writable,
}: {
  projectId: string;
  documentId: string;
  file: AgentFileRef;
  surface: `file:${string}`;
  writable: boolean;
}) {
  const compare = useCompareMode();
  const rows = useReviewRows() ?? [];
  const touch = useCoarsePointer();
  const reverts = usePackageReverts(projectId, surface, documentId);
  if (!compare || compare.documentId !== documentId) return null;
  const pkg = { level: file.level, folder: packageFolderOf(file.path) };
  const revert = reverts(pkg, compare.base === "original" ? "upstream" : "saved", [file.path]);
  const { reference } = compare;
  const focused = rows.findIndex((row) => row.id === compare.changeId);
  const step = (direction: 1 | -1) => {
    const next = rows.at((focused + direction + rows.length) % rows.length);
    if (next) compare.focus(next.id);
  };
  return (
    <>
      <DocumentSubheaderPortal>
        <ReviewSideHeader
          base={{ icon: Package, label: compare.label }}
          current={{ icon: FilePen, label: t`Yours` }}
        />
      </DocumentSubheaderPortal>
      <DocumentBottomDockPortal>
        <div
          data-compare-bar={compare.base}
          className="surface-float pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-xl px-1.5 py-1"
        >
          {reference.status === "failed" ? (
            <span role="status" className="px-1.5 text-xs text-destructive">
              {reference.missing
                ? t`The original isn't available`
                : compare.base === "original"
                  ? t`Couldn't load the original`
                  : t`Couldn't load the saved version`}
            </span>
          ) : (
            <>
              <span className="max-w-40 truncate px-1 text-xs text-muted-foreground">
                {compare.label}
              </span>
              <ReviewStepper
                count={rows.length}
                focusedIndex={focused}
                disabled={reference.status === "loading" || rows.length === 0}
                onStep={step}
                touch={touch}
                label={t`Changes in this file`}
              />
              {writable && reference.status === "ready" ? (
                <>
                  <ToolbarDivider />
                  <PackageRevertAction
                    action={{
                      ...revert,
                      apply: () => {
                        compare.close();
                        revert.apply();
                      },
                    }}
                  />
                </>
              ) : null}
            </>
          )}
          <ToolbarDivider />
          <IconButton size="xs" label={t`Close`} tooltip={t`Close (Esc)`} onClick={compare.close}>
            <X aria-hidden />
          </IconButton>
        </div>
      </DocumentBottomDockPortal>
    </>
  );
}
