import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type {
  AgentFileChange,
  AgentFileStatus,
  AgentFinding,
  AgentPackageStatus,
  AgentsLevel,
} from "@meridian/contracts/agents";
import { BookOpen, Bot, ChevronRight, GitBranch } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useReinstallDependencies } from "@/client/query/agent-commands";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";
import { type AgentKind, AgentKindToggle } from "./AgentKindToggle";
import { scopeLabelOf } from "./agents-flat-list";
import { compactSourceLabel } from "./agents-manager-store";
import { groupedFindings } from "./findings";
import { PackageChanges } from "./PackageChanges";
import { PackageRevertAction, usePackageReverts } from "./PackageRevertAction";
import { PackageSave } from "./PackageSave";
import { PackageUpdate } from "./PackageUpdate";
import {
  type PackageRef,
  packageImportOf,
  packageTitleOf,
  requiringPackageTitles,
} from "./package-reference";
import { ErrorGroups, NoteGroups } from "./ResultLists";

export type DiffTarget = {
  pkg: PackageRef;
  change: AgentFileChange;
  compareWith: "saved" | "upstream";
};

export type PackageFiles = {
  agents: AgentFileStatus[];
  skills: AgentFileStatus[];
};

export type ItemMetaMap = Map<string, { name: string; description: string }>;

export function PaneScrollBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        // Bottom room keeps the last row clear of the manager's floating receipt.
        "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pt-4 pb-[calc(4.5rem+env(safe-area-inset-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] pr-[calc(1rem+env(safe-area-inset-right))] @[40rem]/agents-manager:px-9 @[40rem]/agents-manager:pt-7",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PackageOverviewPane({
  projectId,
  pkg,
  status,
  packages,
  files,
  writable,
  updateVersion,
  agentMetaByKey,
  skillMetaBySlug,
  onOpenFile,
  onCompareFile,
}: {
  projectId: string;
  pkg: PackageRef;
  status: AgentPackageStatus | undefined;
  packages: readonly AgentPackageStatus[];
  files: PackageFiles;
  writable: boolean;
  updateVersion?: string | null;
  agentMetaByKey: ItemMetaMap;
  skillMetaBySlug: ItemMetaMap;
  onOpenFile: (level: AgentsLevel, path: string) => void;
  onCompareFile: (pkg: PackageRef, path: string) => void;
}) {
  const takeUpstream = usePackageReverts(projectId, "package");
  const title = pkg.folder ? packageTitleOf(pkg, status) : t`Custom Agents & skills`;
  const scopeLabel = scopeLabelOf(pkg.level);
  const importInfo = packageImportOf(status);
  const reinstallDependencies = useReinstallDependencies(
    projectId,
    pkg,
    title,
    Boolean(writable && importInfo && status?.state !== "removed"),
  );
  const requiredBy = requiringPackageTitles(status, packages);
  const canUpdate = writable && status?.state !== "removed" && importInfo?.chosen && importInfo.url;
  const deletedUpstream = importInfo?.deleted ?? [];
  const { errors, missingDependencies, warnings } = groupedFindings(status?.findings ?? []);
  const errorCount = [...errors.values()].reduce((count, own) => count + own.length, 0);
  const warningCount = warnings.size + missingDependencies.length;
  return (
    <PaneScrollBody>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-3 @[40rem]/agents-manager:pr-8">
        <div className="w-full min-w-0 @[40rem]/agents-manager:w-auto @[40rem]/agents-manager:flex-1">
          <h2 className={cn(role.sectionHeading, "break-words")}>{title}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {importInfo?.url ? (
              <span className="inline-flex min-w-0 items-center gap-1">
                <GitBranch aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{compactSourceLabel(importInfo.url)}</span>
              </span>
            ) : importInfo?.uploadName ? (
              <span className="wrap-anywhere">{importInfo.uploadName}</span>
            ) : null}
            {importInfo?.version ? (
              <span>{importInfo.version}</span>
            ) : importInfo?.url && importInfo.commit ? (
              <span className="font-mono text-muted-foreground">
                {importInfo.commit.slice(0, 7)}
              </span>
            ) : null}
            <span>{scopeLabel}</span>
            {requiredBy.length > 0 ? <span>{t`Required by ${requiredBy.join(", ")}`}</span> : null}
          </div>
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {writable ? (
            <PackageSave
              projectId={projectId}
              pkg={pkg}
              status={status}
              look="overview"
              surface="package"
            />
          ) : status && status.changes.length > 0 ? (
            <PackageChanges projectId={projectId} pkg={pkg} status={status} showLabel />
          ) : null}

          {canUpdate ? (
            <PackageUpdate
              projectId={projectId}
              pkg={pkg}
              surface="manager"
              version={updateVersion}
            />
          ) : null}
        </div>
      </header>

      <div className="flex flex-col gap-5">
        {deletedUpstream.length > 0 ? (
          <section className="flex flex-col gap-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">
              <Trans>Deleted from your copy</Trans>
            </h3>
            <ul className="flex max-h-40 flex-col overflow-y-auto rounded-lg border border-border-subtle bg-chrome p-1">
              {deletedUpstream.map((file) => {
                const levelPath = `${pkg.folder}${file}`;

                return (
                  <li
                    key={file}
                    className="flex items-center justify-between gap-2 px-2 py-1 text-xs"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground line-through">
                      {file}
                    </span>
                    {writable ? (
                      <PackageRevertAction action={takeUpstream(pkg, "upstream", [levelPath])} />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {errorCount > 0 ? (
          <div className="flex flex-col gap-1.5 rounded-lg border border-destructive/30 bg-destructive-tint p-3 text-xs text-destructive">
            <p className="font-medium">
              {plural(errorCount, { one: "# error", other: "# errors" })}
            </p>
            <ErrorGroups
              errors={errors}
              level={pkg.level}
              label={(file) => file}
              open={(file) => onOpenFile(pkg.level, `${pkg.folder}${file}`)}
            />
          </div>
        ) : null}

        {warningCount > 0 ? (
          <CollapsiblePackageNotes
            key={`${pkg.level}|${pkg.folder}`}
            level={pkg.level}
            count={warningCount}
            missingDependencies={missingDependencies}
            warnings={warnings}
            onOpenFile={(file) => onOpenFile(pkg.level, `${pkg.folder}${file}`)}
            reinstallDependencies={reinstallDependencies}
          />
        ) : null}

        {files.agents.length > 0 || files.skills.length > 0 ? (
          <PackageItemsList
            agents={files.agents}
            skills={files.skills}
            agentMetaByKey={agentMetaByKey}
            skillMetaBySlug={skillMetaBySlug}
            hasImport={Boolean(importInfo)}
            writable={writable}
            onSelect={(file) => onOpenFile(file.level, file.path)}
            onCompare={(file) => onCompareFile(pkg, file.path)}
            revertAction={(file) => takeUpstream(pkg, "upstream", [file.path])}
          />
        ) : status ? (
          <p className="text-sm text-muted-foreground">
            {status.state === "removed" ? (
              <Trans>Removed. Save to stop using it.</Trans>
            ) : (
              <Trans>No Agents or skills in this package yet.</Trans>
            )}
          </p>
        ) : null}
      </div>
    </PaneScrollBody>
  );
}

function CollapsiblePackageNotes({
  level,
  count,
  missingDependencies,
  warnings,
  onOpenFile,
  reinstallDependencies,
}: {
  level: AgentsLevel;
  count: number;
  missingDependencies: AgentFinding[];
  warnings: Map<string, Set<string>>;
  onOpenFile: (file: string) => void;
  reinstallDependencies?: { onClick: () => void; pending: boolean };
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-border-subtle bg-ink-fill/40 text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="focus-ring flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-left font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <span>{plural(count, { one: "# note", other: "# notes" })}</span>
      </button>
      {open ? (
        <div className="border-t border-border-subtle px-3 py-2.5 text-warning-ink">
          <NoteGroups
            level={level}
            missingDependencies={missingDependencies}
            warnings={warnings}
            label={(file) => file}
            open={onOpenFile}
            reinstallDependencies={reinstallDependencies}
          />
        </div>
      ) : null}
    </div>
  );
}

function PackageItemsList({
  agents,
  skills,
  agentMetaByKey,
  skillMetaBySlug,
  hasImport,
  writable,
  onSelect,
  onCompare,
  revertAction,
}: {
  agents: readonly AgentFileStatus[];
  skills: readonly AgentFileStatus[];
  agentMetaByKey: ItemMetaMap;
  skillMetaBySlug: ItemMetaMap;
  hasImport: boolean;
  writable: boolean;
  onSelect: (file: AgentFileStatus) => void;
  onCompare: (file: AgentFileStatus) => void;
  revertAction: (file: AgentFileStatus) => ReturnType<ReturnType<typeof usePackageReverts>>;
}) {
  const [kind, setKind] = useState<AgentKind>("agent");
  const both = agents.length > 0 && skills.length > 0;
  const shownKind: AgentKind = agents.length === 0 ? "skill" : skills.length === 0 ? "agent" : kind;
  const items = shownKind === "agent" ? agents : skills;
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      {both ? (
        <AgentKindToggle
          value={kind}
          onChange={setKind}
          agentCount={agents.length}
          skillCount={skills.length}
          className="max-w-xs"
        />
      ) : (
        <h3 className="flex items-baseline gap-2 text-xs font-medium text-muted-foreground">
          <span>{shownKind === "agent" ? <Trans>Agents</Trans> : <Trans>Skills</Trans>}</span>
          <span className="tabular-nums">{items.length}</span>
        </h3>
      )}
      <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-paper">
        {items.map((item) => {
          const meta =
            item.kind === "agent"
              ? (agentMetaByKey.get(`${item.level}:${item.path}`) ??
                agentMetaByKey.get(`${item.level}:slug:${item.slug}`))
              : skillMetaBySlug.get(item.slug);
          const editedFromUpstream = hasImport && item.upstream === "edited";
          return (
            <PackageItemRow
              key={`${item.level}:${item.path}`}
              item={item}
              displayName={meta?.name || item.slug}
              description={meta?.description || ""}
              editedFromUpstream={editedFromUpstream}
              writable={writable}
              onSelect={() => onSelect(item)}
              onCompare={() => onCompare(item)}
              revertAction={editedFromUpstream ? revertAction(item) : undefined}
            />
          );
        })}
      </ul>
    </section>
  );
}

function PackageItemRow({
  item,
  displayName,
  description,
  editedFromUpstream,
  writable,
  onSelect,
  onCompare,
  revertAction,
}: {
  item: AgentFileStatus;
  displayName: string;
  description: string;
  editedFromUpstream: boolean;
  writable: boolean;
  onSelect: () => void;
  onCompare: () => void;
  revertAction?: ReturnType<ReturnType<typeof usePackageReverts>>;
}) {
  const Icon = item.kind === "agent" ? Bot : BookOpen;
  const hiddenByThisSpace = item.level === "user" && item.hiddenBy === "project";
  const statusNote =
    item.unavailableReasons.length > 0
      ? t`Unavailable`
      : item.hiddenBy && !hiddenByThisSpace
        ? t`Replaced`
        : item.change
          ? t`Unsaved`
          : null;

  return (
    <li className="flex flex-col gap-1.5 px-3.5 py-2.5 transition-colors hover:bg-ink-fill @[36rem]/agents-manager:flex-row @[36rem]/agents-manager:items-start @[36rem]/agents-manager:gap-3">
      <button
        type="button"
        onClick={onSelect}
        className="focus-ring flex min-w-0 flex-1 cursor-pointer items-start gap-3 rounded-sm text-left"
      >
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-medium text-foreground">{displayName}</span>
            {statusNote ? (
              <span
                className={cn(
                  "shrink-0 text-xs",
                  item.unavailableReasons.length > 0 ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {statusNote}
              </span>
            ) : null}
          </span>
          {description ? (
            <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{description}</span>
          ) : null}
          {hiddenByThisSpace ? (
            <span className="mt-1 block text-xs text-muted-foreground">
              <Trans>Hidden here by This Space</Trans>
            </span>
          ) : null}
        </span>
      </button>
      {editedFromUpstream ? (
        <span className="flex shrink-0 items-center gap-1 pl-7 @[36rem]/agents-manager:self-center @[36rem]/agents-manager:pl-0">
          <Button type="button" variant="quiet" size="xs" onClick={onCompare}>
            <Trans>Compare with original</Trans>
          </Button>
          {writable && revertAction ? <PackageRevertAction action={revertAction} /> : null}
        </span>
      ) : null}
    </li>
  );
}
