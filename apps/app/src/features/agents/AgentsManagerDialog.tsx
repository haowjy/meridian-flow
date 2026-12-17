import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentPackageStatus,
  agentsRootOf,
  importPackageResponseSchema,
} from "@meridian/contracts/agents";
import { ArrowLeft, FileText, Package, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  type AgentCommand,
  useAgentCommandRecords,
  useAgentCommands,
} from "@/client/query/agent-commands";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import { useAgentFiles, useAgentPackageUpdates } from "@/client/query/useAgentFiles";
import { useSelectionAvailableSkills } from "@/client/query/useAvailableSkills";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { ListRow } from "@/components/ui/list-row";
import { PhoneTakeover } from "@/components/ui/phone-shell";
import { usePortalContainer } from "@/components/ui/portal-container";
import type { RowMenu } from "@/components/ui/row-menu";
import { SectionLabel } from "@/components/ui/section-label";
import { usePhoneSheet } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import { visibleAgentPackages } from "./agent-entry-actions";
import { useAgentFileDocument, useOpenAgentFile } from "./agent-file-document";
import {
  type AgentsManagerSelection,
  backToAgentsManagerList,
  backToImportSource,
  closeAgentsManager,
  sameManagerSelection,
  selectAgentsManagerItem,
  useAgentsManagerState,
} from "./agents-manager-store";
import { ImportJobPane } from "./ImportJobPane";
import { PackageActionReceipts } from "./PackageActionReceipts";
import { PackageImportPane } from "./PackageImportPane";
import { type DiffTarget, type PackageFiles, PackageOverviewPane } from "./PackageOverviewPane";
import {
  type PackageRef,
  packageFolderOf,
  packageImportOf,
  packageTitleOf,
  statusOf,
} from "./package-reference";
import { SavedDiffDialog } from "./SavedDiffDialog";

const AGENTS_SCHEMES = ["space", "home"] as const;
const EMPTY_PACKAGE_FILES: PackageFiles = { agents: [], skills: [] };

type RailItem = {
  key: string;
  selection: AgentsManagerSelection;
  label: string;
  subtitle?: string;
  icon: typeof Package;
  indicator?: "error" | "unsaved";
  depth?: number;
};

type RailGroupData = {
  key: string;
  label: ReactNode;
  items: RailItem[];
};

function packageKey(pkg: PackageRef): string {
  return `${pkg.level}|${pkg.folder}`;
}

function railPackageTitle(pkg: PackageRef, status?: AgentPackageStatus): string {
  if (!pkg.folder) return t`Custom`;
  return packageTitleOf(pkg, status);
}

function countSummary(agentCount: number, skillCount: number): string {
  const parts: string[] = [];
  if (agentCount > 0) {
    parts.push(plural(agentCount, { one: "# Agent", other: "# Agents" }));
  }
  if (skillCount > 0) {
    parts.push(plural(skillCount, { one: "# skill", other: "# skills" }));
  }
  if (parts.length === 0) return t`No items`;
  return parts.join(", ");
}

function makePackageRailItem(pkg: AgentPackageStatus, pkgFiles: PackageFiles): RailItem {
  const hasErrors = pkg.findings.some((finding) => finding.severity === "error");
  const unsaved = pkg.state !== "saved";
  return {
    key: packageKey(pkg),
    selection: { kind: "package", pkg: { level: pkg.level, folder: pkg.folder } },
    label: railPackageTitle(pkg, pkg),
    subtitle:
      pkg.state === "removed"
        ? t`Removed`
        : countSummary(pkgFiles.agents.length, pkgFiles.skills.length),
    icon: pkg.folder ? Package : FileText,
    indicator: hasErrors ? "error" : unsaved ? "unsaved" : undefined,
  };
}

export function AgentsManagerDialogHost({ projectId }: { projectId: string }) {
  const state = useAgentsManagerState(projectId);
  const openFile = useOpenAgentFile(projectId);
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null);
  const openManagerFile = useCallback(
    (level: PackageRef["level"], path: string) => {
      closeAgentsManager(projectId);
      openFile(level, path);
    },
    [openFile, projectId],
  );
  const compareFile = useCallback(
    (pkg: PackageRef, path: string) =>
      setDiffTarget({ pkg, change: { path, change: "changed" }, compareWith: "upstream" }),
    [],
  );
  const portalContainer = usePortalContainer();
  const receipts = (placement: ReceiptsPlacement) => (
    <ManagerFloatingReceipts
      projectId={projectId}
      placement={placement}
      onCompareFile={compareFile}
      onOpenFile={openManagerFile}
    />
  );
  return (
    <>
      {state.open ? (
        <AgentsManagerDialog
          projectId={projectId}
          receipts={receipts("manager")}
          onCompareFile={compareFile}
        />
      ) : (
        typeof document !== "undefined" &&
        createPortal(receipts("page"), portalContainer ?? document.body)
      )}
      {diffTarget ? (
        <ManagerDiffDialogHost
          projectId={projectId}
          diffTarget={diffTarget}
          onClose={() => setDiffTarget(null)}
        />
      ) : null}
    </>
  );
}

type ReceiptsPlacement = "manager" | "page";

// Inside the manager the receipts render within the dialog, so its focus trap and aria-hidden
// siblings don't hide Undo; on the page they sit below popovers and menus (z-50), so a picker
// opened over the composer isn't covered by a lingering receipt.
function ManagerFloatingReceipts({
  projectId,
  placement,
  onCompareFile,
  onOpenFile,
}: {
  projectId: string;
  placement: ReceiptsPlacement;
  onCompareFile: (pkg: PackageRef, path: string) => void;
  onOpenFile: (level: PackageRef["level"], path: string) => void;
}) {
  return (
    <div
      data-floating-notice
      className={cn(
        "pointer-events-none inset-x-3 flex flex-col items-center gap-2 empty:hidden",
        placement === "manager"
          ? "absolute bottom-[calc(1rem+env(safe-area-inset-bottom))] z-10"
          : "fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40",
      )}
    >
      <PackageActionReceipts
        projectId={projectId}
        surface={["manager", "package"]}
        look="pill"
        latestOnly
        autoDismiss
        showFailedImports={placement === "page"}
        className="flex max-w-full flex-col items-center gap-2"
        onCompareFile={onCompareFile}
        onOpenFile={onOpenFile}
      />
    </div>
  );
}

function ManagerDiffDialogHost({
  projectId,
  diffTarget,
  onClose,
}: {
  projectId: string;
  diffTarget: DiffTarget;
  onClose: () => void;
}) {
  const files = useAgentFiles(projectId);
  const documentOf = useAgentFileDocument(projectId);
  const diffStatus = statusOf(files?.packages, diffTarget.pkg);
  const diffImportInfo = packageImportOf(diffStatus);
  return (
    <SavedDiffDialog
      projectId={projectId}
      pkg={diffTarget.pkg}
      saveId={diffStatus?.saveId ?? null}
      change={diffTarget.change}
      documentId={documentOf(diffTarget.pkg.level, diffTarget.change.path)}
      compareWith={diffTarget.compareWith}
      upstreamCommit={diffImportInfo?.commit ?? null}
      onClose={onClose}
    />
  );
}

function AgentsManagerDialog({
  projectId,
  receipts,
  onCompareFile,
}: {
  projectId: string;
  receipts: ReactNode;
  onCompareFile: (pkg: PackageRef, path: string) => void;
}) {
  const state = useAgentsManagerState(projectId);
  const commands = useAgentCommandRecords(projectId);
  const managerCommands = useAgentCommands(projectId, "manager");
  const jobs = useMemo(
    () =>
      commands.filter(
        (record): record is AgentCommand<"agent_import"> =>
          !record.projectionOnly &&
          record.kind === "agent_import" &&
          (record.state === "never" || (record.state === "sending" && !record.body.preview)),
      ),
    [commands],
  );
  const isPhone = usePhoneSheet();
  const files = useAgentFiles(projectId);
  const updateVersionOf = useAgentPackageUpdates(projectId, files);
  const { canEditSpace } = useSpaceRole(projectId);
  const trees = useProjectTreeViews(projectId, AGENTS_SCHEMES, {});
  const projectTree = trees.space.tree;
  const userTree = trees.home.tree;
  const catalog = useAgentCatalog(true, projectId);
  const skillsQuery = useSelectionAvailableSkills(Boolean(projectId), projectId);
  const documentOf = useAgentFileDocument(projectId);
  const openFile = useOpenAgentFile(projectId);

  const visiblePackages = useMemo(
    () => visibleAgentPackages(files?.packages, projectTree, userTree),
    [files, projectTree, userTree],
  );

  const projectPackages = useMemo(
    () => visiblePackages.filter((pkg) => pkg.level === "project"),
    [visiblePackages],
  );
  const userPackages = useMemo(
    () => visiblePackages.filter((pkg) => pkg.level === "user"),
    [visiblePackages],
  );

  const filesByPackageKey = useMemo(() => {
    const byKey = new Map<string, PackageFiles>();
    for (const file of files?.files ?? []) {
      const key = packageKey({ level: file.level, folder: packageFolderOf(file.path) });
      let bucket = byKey.get(key);
      if (!bucket) {
        bucket = { agents: [], skills: [] };
        byKey.set(key, bucket);
      }
      if (file.kind === "agent") bucket.agents.push(file);
      else bucket.skills.push(file);
    }
    return byKey;
  }, [files]);

  const agentMetaByKey = useMemo(() => {
    const map = new Map<string, { name: string; description: string }>();
    for (const command of commands) {
      if (command.kind !== "agent_import" || !command.body.preview) continue;
      const level = command.body.ref.level;
      for (const pkg of command.body.preview.packages) {
        for (const item of pkg.items) {
          if (item.kind !== "agent") continue;
          const meta = { name: item.name, description: item.description };
          map.set(`${level}:${item.path}`, meta);
          map.set(`${level}:slug:${item.slug}`, meta);
        }
      }
    }
    for (const item of catalog.agents ?? []) {
      if (item.path) {
        map.set(`${item.level}:${item.path}`, { name: item.name, description: item.description });
      }
      map.set(`${item.level}:slug:${item.slug}`, {
        name: item.name,
        description: item.description,
      });
    }
    return map;
  }, [catalog.agents, commands]);

  const skillMetaBySlug = useMemo(() => {
    const map = new Map<string, { name: string; description: string }>();
    for (const command of commands) {
      if (command.kind !== "agent_import" || !command.body.preview) continue;
      for (const pkg of command.body.preview.packages) {
        for (const item of pkg.items) {
          if (item.kind !== "skill") continue;
          map.set(item.slug, { name: item.name, description: item.description });
        }
      }
    }
    for (const item of skillsQuery.skills ?? []) {
      map.set(item.slug, { name: item.name, description: item.description });
    }
    return map;
  }, [commands, skillsQuery.skills]);

  const activeSelection: AgentsManagerSelection | null = useMemo(() => {
    const fallback: AgentsManagerSelection | null = isPhone ? null : { kind: "import" };
    const selection = state.selection;
    if (selection?.kind === "import") return selection;
    if (selection?.kind === "pending") {
      if (jobs.some((job) => job.id === selection.id)) return selection;
      const record = commands.find((command) => command.id === selection.id);
      if (record?.kind === "agent_import") {
        if (record.state === "sending" && record.body.preview) {
          return { kind: "package", pkg: record.body.ref };
        }
        if (record.state === "done") {
          const parsed = importPackageResponseSchema.safeParse(record.outcome?.result);
          if (parsed.success && parsed.data.ok) {
            const pkg = { level: record.body.ref.level, folder: parsed.data.folder };
            return !files || statusOf(visiblePackages, pkg) ? { kind: "package", pkg } : fallback;
          }
        }
      }
      return fallback;
    }
    if (selection?.kind === "package") {
      if (!files || statusOf(visiblePackages, selection.pkg)) return selection;
      const failed = jobs.findLast(
        (job) =>
          job.state === "never" &&
          job.body.ref.level === selection.pkg.level &&
          job.body.ref.folder === selection.pkg.folder,
      );
      if (failed) return { kind: "pending", id: failed.id };
      const renamed = commands.findLast((command) => {
        if (
          command.kind !== "agent_import" ||
          command.state !== "done" ||
          command.body.ref.level !== selection.pkg.level ||
          command.body.ref.folder !== selection.pkg.folder
        )
          return false;
        const parsed = importPackageResponseSchema.safeParse(command.outcome?.result);
        return parsed.success && parsed.data.ok && parsed.data.folder !== selection.pkg.folder;
      });
      if (renamed) {
        const parsed = importPackageResponseSchema.safeParse(renamed.outcome?.result);
        if (parsed.success && parsed.data.ok) {
          const pkg = { level: selection.pkg.level, folder: parsed.data.folder };
          if (statusOf(visiblePackages, pkg)) return { kind: "package", pkg };
        }
      }
      return fallback;
    }
    if (isPhone) return null;
    const first = projectPackages[0] ?? userPackages[0];
    if (first) {
      return { kind: "package", pkg: { level: first.level, folder: first.folder } };
    }
    return files ? fallback : null;
  }, [
    isPhone,
    jobs,
    commands,
    state.selection,
    files,
    visiblePackages,
    projectPackages,
    userPackages,
  ]);
  const phoneDetail = Boolean(isPhone && activeSelection !== null);

  const close = useCallback(() => closeAgentsManager(projectId), [projectId]);

  const openManagerFile = (level: PackageRef["level"], path: string) => {
    if (!documentOf(level, path)) return;
    close();
    openFile(level, path);
  };

  const select = useCallback(
    (next: AgentsManagerSelection) => {
      if (state.selection && sameManagerSelection(state.selection, next)) return;
      const level =
        next.kind === "import" && activeSelection?.kind === "package"
          ? activeSelection.pkg.level
          : undefined;
      selectAgentsManagerItem(projectId, next, level);
    },
    [activeSelection, projectId, state.selection],
  );

  const railGroups = useMemo<RailGroupData[]>(() => {
    const groups: RailGroupData[] = [];
    for (const [level, packages] of [
      ["project", projectPackages],
      ["user", userPackages],
    ] as const) {
      const ownJobs = jobs.filter((job) => job.body.ref.level === level);
      const optimistic: RailItem[] = ownJobs.map((job) => ({
        key: job.id,
        selection: { kind: "pending", id: job.id },
        label: job.body.title ?? "",
        subtitle: job.state !== "never" ? t`Importing…` : undefined,
        icon: Package,
        indicator: job.state !== "never" ? undefined : "error",
      }));
      const shown = packages.filter(
        (pkg) =>
          !ownJobs.some((job) => job.state !== "never" && job.body.ref.folder === pkg.folder),
      );
      const itemOf = (pkg: AgentPackageStatus) =>
        makePackageRailItem(pkg, filesByPackageKey.get(packageKey(pkg)) ?? EMPTY_PACKAGE_FILES);
      // A package nests under every installed pack that requires it, one level deep (requiredBy
      // is already flattened to installed packs). A pack installed on purpose is also top-level;
      // a dependency is top-level only when none of its parents is shown.
      const parentFolders = new Set(
        shown.filter((pkg) => pkg.import?.chosen).map((pkg) => pkg.folder),
      );
      const isDependency = (pkg: AgentPackageStatus) =>
        !!pkg.import &&
        !pkg.import.chosen &&
        pkg.import.requiredBy.some((folder) => parentFolders.has(folder));
      const items = [
        ...shown
          .filter((pkg) => !isDependency(pkg))
          .flatMap((pkg) => {
            const dependencies = pkg.import?.chosen
              ? shown.filter((dep) => dep.import?.requiredBy.includes(pkg.folder))
              : [];
            return [
              itemOf(pkg),
              ...dependencies.map((dep) => ({
                ...itemOf(dep),
                key: `${packageKey(pkg)}>${packageKey(dep)}`,
                depth: 1,
              })),
            ];
          }),
        ...optimistic,
      ];
      if (items.length)
        groups.push({
          key: level,
          label: level === "project" ? <Trans>This Space</Trans> : <Trans>All my Spaces</Trans>,
          items,
        });
    }
    return groups;
  }, [jobs, projectPackages, userPackages, filesByPackageKey]);

  const activePackageStatus =
    activeSelection?.kind === "package"
      ? statusOf(visiblePackages, activeSelection.pkg)
      : undefined;

  const activeJob =
    activeSelection?.kind === "pending"
      ? jobs.find((job) => job.id === activeSelection.id)
      : undefined;
  const rightPane =
    activeSelection?.kind === "import" ? (
      <PackageImportPane
        projectId={projectId}
        canEditSpace={canEditSpace}
        phase={state.phase}
        isPhone={Boolean(isPhone)}
      />
    ) : activeSelection?.kind === "pending" ? (
      activeJob ? (
        <ImportJobPane job={activeJob} projectId={projectId} />
      ) : null
    ) : activeSelection ? (
      <PackageOverviewPane
        projectId={projectId}
        pkg={activeSelection.pkg}
        status={activePackageStatus}
        packages={visiblePackages}
        updateVersion={updateVersionOf(activePackageStatus)}
        files={filesByPackageKey.get(packageKey(activeSelection.pkg)) ?? EMPTY_PACKAGE_FILES}
        writable={activeSelection.pkg.level === "user" || canEditSpace}
        agentMetaByKey={agentMetaByKey}
        skillMetaBySlug={skillMetaBySlug}
        onOpenFile={openManagerFile}
        onCompareFile={onCompareFile}
      />
    ) : null;

  function deleteMenu(selection: AgentsManagerSelection): RowMenu | undefined {
    if (selection.kind !== "package" || !selection.pkg.folder) return;
    const pkg = selection.pkg;
    const { level, folder } = pkg;
    const tree = level === "project" ? projectTree : userTree;
    if (level === "project" && !canEditSpace) return;
    const entry = tree?.findFolder(`/${agentsRootOf(level).path}/${folder.slice(0, -1)}`);
    if (!entry) return;
    const name = railPackageTitle(pkg, statusOf(visiblePackages, pkg));
    return {
      groups: [[{ id: "delete", label: <Trans>Delete</Trans>, icon: Trash2, destructive: true }]],
      onSelect: () => {
        if (!state.selection && activeSelection && sameManagerSelection(activeSelection, selection))
          select(selection);
        void managerCommands.submit("agent_delete", pkg, { folder }, name);
      },
    };
  }

  const rail = (
    <>
      <ListRow
        icon={Plus}
        title={t`Import`}
        current={!isPhone && activeSelection?.kind === "import" ? "page" : undefined}
        onOpen={() => select({ kind: "import" })}
      />
      <nav className="flex flex-col gap-4" aria-label={t`Installed packages`}>
        {railGroups.map((group) => (
          <div key={group.key} className="flex flex-col gap-1">
            <SectionLabel className="px-2">{group.label}</SectionLabel>
            <div className="flex flex-col gap-0.5">
              {group.items.map((item) => (
                <RailItemButton
                  key={item.key}
                  item={item}
                  active={
                    !isPhone &&
                    activeSelection !== null &&
                    sameManagerSelection(activeSelection, item.selection)
                  }
                  menu={deleteMenu(item.selection)}
                  onSelect={() => select(item.selection)}
                />
              ))}
            </div>
          </div>
        ))}
      </nav>
    </>
  );

  return (
    <>
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        {isPhone === null ? null : isPhone ? (
          <PhoneTakeover
            title={<Trans>Agents &amp; skills</Trans>}
            description={
              <Trans>Manage installed Agent and skill packages or import new ones.</Trans>
            }
            closeLabel={t`Close`}
            leading={
              phoneDetail ? (
                <IconButton
                  size="sm"
                  label={
                    activeSelection?.kind === "import" && state.phase.kind === "review"
                      ? t`Back to import`
                      : t`Back to packages`
                  }
                  onClick={() => {
                    if (activeSelection?.kind === "import" && state.phase.kind === "review") {
                      backToImportSource(projectId);
                    } else {
                      backToAgentsManagerList(projectId);
                    }
                  }}
                >
                  <ArrowLeft aria-hidden />
                </IconButton>
              ) : undefined
            }
          >
            {phoneDetail ? (
              rightPane
            ) : (
              <div className="app-scroll flex min-h-0 flex-1 flex-col gap-4 px-3 pt-4 pb-[calc(4.5rem+env(safe-area-inset-bottom))]">
                {rail}
              </div>
            )}
            {receipts}
          </PhoneTakeover>
        ) : (
          <DialogContent
            size="viewer"
            padding="none"
            className="@container/agents-manager flex h-[min(54rem,calc(100svh-3rem))] gap-0 overflow-hidden"
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-col @[40rem]/agents-manager:flex-row">
              <aside className="flex shrink-0 flex-col gap-3 overflow-y-auto border-b border-border-subtle bg-ink-fill px-3 pt-4 pb-3 @[40rem]/agents-manager:w-60 @[40rem]/agents-manager:gap-4 @[40rem]/agents-manager:border-r @[40rem]/agents-manager:border-b-0 @[40rem]/agents-manager:py-5 @[52rem]/agents-manager:w-64">
                <DialogTitle className="px-2 pr-10 @[40rem]/agents-manager:pr-2">
                  <Trans>Agents &amp; skills</Trans>
                </DialogTitle>
                <DialogDescription className="sr-only">
                  <Trans>Manage installed Agent and skill packages or import new ones.</Trans>
                </DialogDescription>

                {rail}
              </aside>

              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-paper">
                {rightPane}
                {receipts}
              </div>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function RailItemButton({
  item,
  active,
  onSelect,
  menu,
}: {
  item: RailItem;
  menu?: RowMenu;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <ListRow
      icon={item.icon}
      depth={item.depth}
      title={item.label}
      menu={menu}
      revealActions
      detail={item.subtitle}
      current={active ? "page" : undefined}
      onOpen={onSelect}
      trailing={
        item.indicator ? (
          <span className="flex shrink-0 items-center">
            <span
              aria-hidden
              className={
                item.indicator === "error"
                  ? "size-1.5 rounded-full bg-destructive"
                  : "size-1.5 rounded-full bg-primary"
              }
            />
            <span className="sr-only">
              {item.indicator === "error" ? (
                <Trans>Has errors</Trans>
              ) : (
                <Trans>Unsaved changes</Trans>
              )}
            </span>
          </span>
        ) : undefined
      }
    />
  );
}
