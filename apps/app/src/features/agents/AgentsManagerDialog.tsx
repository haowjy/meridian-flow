import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentFileStatus,
  type AgentPackageStatus,
  importPackageResponseSchema,
} from "@meridian/contracts/agents";
import { Feather, FileText, Package, Plus } from "lucide-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useDocumentSessionRegistry } from "@/client/account/account-context";
import { type AgentCommand, useAgentCommandRecords } from "@/client/query/agent-commands";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { useSelectionAvailableSkills } from "@/client/query/useAvailableSkills";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PhoneTakeover } from "@/components/ui/phone-shell";
import { SectionLabel } from "@/components/ui/section-label";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import { useEntryActions } from "@/features/project/context/entry-drag/entry-actions";
import { useOpenInEditor } from "@/features/project/context/open-project-document";
import { usePhoneShell } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import { visibleAgentPackages } from "./agent-entry-actions";
import {
  copyBuiltinToProject,
  useAgentFileDocument,
  useOpenAgentFile,
} from "./agent-file-document";
import {
  type AgentsManagerSelection,
  closeAgentsManager,
  sameManagerSelection,
  selectAgentsManagerItem,
  useAgentsManagerState,
} from "./agents-manager-store";
import { BuiltinAgentFileDialog } from "./BuiltinAgentFileDialog";
import { ImportJobPane } from "./ImportJobPane";
import { PackageActionReceipts } from "./PackageActionReceipts";
import { PackageImportPane } from "./PackageImportPane";
import {
  BuiltinOverviewPane,
  type DiffTarget,
  type PackageFiles,
  PackageOverviewPane,
} from "./PackageOverviewPane";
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
  subtitle: string;
  icon: typeof Package;
  indicator?: "error" | "unsaved";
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
  if (!state.open) return null;
  return <AgentsManagerDialog projectId={projectId} />;
}

function AgentsManagerDialog({ projectId }: { projectId: string }) {
  const state = useAgentsManagerState(projectId);
  const commands = useAgentCommandRecords(projectId);
  const jobs = useMemo(
    () =>
      commands.filter(
        (record): record is AgentCommand<"agent_import"> =>
          record.kind === "agent_import" && (record.state !== "done" || !record.observed),
      ),
    [commands],
  );
  const isPhone = usePhoneShell();
  const files = useAgentFiles(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const trees = useProjectTreeViews(projectId, AGENTS_SCHEMES, {});
  const projectTree = trees.space.tree;
  const userTree = trees.home.tree;
  const catalog = useAgentCatalog(true, projectId);
  const skillsQuery = useSelectionAvailableSkills(Boolean(projectId), projectId);
  const registry = useDocumentSessionRegistry();
  const entryActions = useEntryActions(projectId, LIVE_VERSION);
  const openFile = useOpenAgentFile(projectId);
  const openInEditor = useOpenInEditor(projectId);
  const documentOf = useAgentFileDocument(projectId);
  const [builtinFile, setBuiltinFile] = useState<AgentFileStatus | null>(null);
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null);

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

  const { filesByPackageKey, builtinFiles } = useMemo(() => {
    const byKey = new Map<string, PackageFiles>();
    const builtin: PackageFiles = { agents: [], skills: [] };
    for (const file of files?.files ?? []) {
      if (file.level === "builtin") {
        if (file.kind === "agent") builtin.agents.push(file);
        else builtin.skills.push(file);
        continue;
      }
      const key = packageKey({ level: file.level, folder: packageFolderOf(file.path) });
      let bucket = byKey.get(key);
      if (!bucket) {
        bucket = { agents: [], skills: [] };
        byKey.set(key, bucket);
      }
      if (file.kind === "agent") bucket.agents.push(file);
      else bucket.skills.push(file);
    }
    return { filesByPackageKey: byKey, builtinFiles: builtin };
  }, [files]);

  const agentMetaByKey = useMemo(() => {
    const map = new Map<string, { name: string; description: string }>();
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
  }, [catalog.agents]);

  const skillMetaBySlug = useMemo(() => {
    const map = new Map<string, { name: string; description: string }>();
    for (const item of skillsQuery.skills ?? []) {
      map.set(item.slug, { name: item.name, description: item.description });
    }
    return map;
  }, [skillsQuery.skills]);

  const activeSelection: AgentsManagerSelection = useMemo(() => {
    const selection = state.selection;
    if (selection && selection.kind !== "pending") return selection;
    if (selection?.kind === "pending") {
      if (jobs.some((job) => job.id === selection.id)) return selection;
      const record = commands.find((command) => command.id === selection.id);
      if (record?.state === "done") {
        const result = importPackageResponseSchema.parse(record.outcome?.result);
        const first = result.ok && result.packages[0];
        if (first) return { kind: "package", pkg: { level: first.level, folder: first.folder } };
      }
    }
    const first = projectPackages[0] ?? userPackages[0];
    if (first) {
      return { kind: "package", pkg: { level: first.level, folder: first.folder } };
    }
    return { kind: "builtin" };
  }, [jobs, commands, state.selection, projectPackages, userPackages]);

  const close = useCallback(() => closeAgentsManager(projectId), [projectId]);

  const openManagerFile = (level: PackageRef["level"], path: string) => {
    close();
    openFile(level, path);
  };

  const select = useCallback(
    (next: AgentsManagerSelection) => {
      if (sameManagerSelection(activeSelection, next)) return;
      const level =
        next.kind === "import" && activeSelection.kind === "package"
          ? activeSelection.pkg.level
          : undefined;
      selectAgentsManagerItem(projectId, next, level);
    },
    [activeSelection, projectId],
  );

  const copyBuiltin = useCallback(
    (file: AgentFileStatus, text: string) => {
      setBuiltinFile(null);
      if (!canEditSpace || !projectTree) return;
      const result = copyBuiltinToProject({
        file,
        text,
        projectId,
        projectTree,
        actions: entryActions.project,
        registry,
      });
      close();
      void openInEditor({
        documentId: result.kind === "existing" ? result.file.documentId : result.documentId,
        focus: true,
      });
    },
    [canEditSpace, projectTree, projectId, entryActions.project, registry, close, openInEditor],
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
        subtitle: job.state !== "never" ? t`Importing…` : t`Couldn't import`,
        icon: Package,
        indicator: job.state !== "never" ? undefined : "error",
      }));
      const items = [
        ...packages
          .filter(
            (pkg) =>
              !ownJobs.some((job) => job.state !== "never" && job.body.ref.folder === pkg.folder),
          )
          .map((pkg) =>
            makePackageRailItem(pkg, filesByPackageKey.get(packageKey(pkg)) ?? EMPTY_PACKAGE_FILES),
          ),
        ...optimistic,
      ];
      if (items.length)
        groups.push({
          key: level,
          label: level === "project" ? <Trans>This Space</Trans> : <Trans>All my Spaces</Trans>,
          items,
        });
    }
    const builtinSubtitle =
      builtinFiles.agents.length === 1 &&
      builtinFiles.skills.length === 0 &&
      builtinFiles.agents[0]?.slug === "general"
        ? t`General`
        : countSummary(builtinFiles.agents.length, builtinFiles.skills.length);
    groups.push({
      key: "builtin",
      label: <Trans>Built in</Trans>,
      items: [
        {
          key: "builtin",
          selection: { kind: "builtin" },
          label: t`Flow`,
          subtitle: builtinSubtitle,
          icon: Feather,
        },
      ],
    });
    return groups;
  }, [jobs, projectPackages, userPackages, filesByPackageKey, builtinFiles]);

  const phoneItems = useMemo(
    () => [
      { key: "import", selection: { kind: "import" } as const, label: t`Import`, icon: Plus },
      ...railGroups.flatMap((group) => group.items),
    ],
    [railGroups],
  );

  const activePackageStatus =
    activeSelection.kind === "package" ? statusOf(visiblePackages, activeSelection.pkg) : undefined;
  const activePackageImport =
    activeSelection.kind === "package" ? packageImportOf(activePackageStatus) : null;

  const activeJob =
    activeSelection.kind === "pending"
      ? jobs.find((job) => job.id === activeSelection.id)
      : undefined;
  const rightPane =
    activeSelection.kind === "import" ? (
      <PackageImportPane projectId={projectId} canEditSpace={canEditSpace} phase={state.phase} />
    ) : activeSelection.kind === "pending" ? (
      activeJob ? (
        <ImportJobPane job={activeJob} projectId={projectId} />
      ) : null
    ) : activeSelection.kind === "builtin" ? (
      <BuiltinOverviewPane
        files={builtinFiles}
        agentMetaByKey={agentMetaByKey}
        skillMetaBySlug={skillMetaBySlug}
        onOpenBuiltin={setBuiltinFile}
      />
    ) : (
      <PackageOverviewPane
        projectId={projectId}
        pkg={activeSelection.pkg}
        status={activePackageStatus}
        files={filesByPackageKey.get(packageKey(activeSelection.pkg)) ?? EMPTY_PACKAGE_FILES}
        writable={activeSelection.pkg.level === "user" || canEditSpace}
        agentMetaByKey={agentMetaByKey}
        skillMetaBySlug={skillMetaBySlug}
        onOpenFile={openManagerFile}
        onOpenDiff={setDiffTarget}
      />
    );

  const pane = (
    <>
      <PackageActionReceipts
        projectId={projectId}
        canEditSpace={canEditSpace}
        onOpenFile={openManagerFile}
      />
      {rightPane}
    </>
  );
  const diffStatus = diffTarget ? statusOf(visiblePackages, diffTarget.pkg) : undefined;
  const diffImportInfo = diffTarget ? packageImportOf(diffStatus) : activePackageImport;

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
            belowTitle={
              <nav
                className="flex items-center gap-1.5 overflow-x-auto pb-2.5"
                aria-label={t`Agent packages`}
                style={{
                  paddingLeft: "calc(0.75rem + env(safe-area-inset-left))",
                  paddingRight: "calc(0.75rem + env(safe-area-inset-right))",
                }}
              >
                {phoneItems.map((item) => {
                  const Icon = item.icon;
                  const active = sameManagerSelection(activeSelection, item.selection);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => select(item.selection)}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "focus-ring flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition-colors active:scale-[0.98]",
                        active
                          ? "border-transparent bg-ink-fill-strong text-foreground"
                          : "border-border-subtle text-muted-foreground",
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" aria-hidden />
                      {item.label}
                    </button>
                  );
                })}
              </nav>
            }
          >
            <div className="flex min-h-0 flex-1 flex-col">{pane}</div>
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

                <button
                  type="button"
                  onClick={() => select({ kind: "import" })}
                  aria-current={activeSelection.kind === "import" ? "page" : undefined}
                  className={cn(
                    "focus-ring flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-sm font-medium transition-colors",
                    activeSelection.kind === "import"
                      ? "border-transparent bg-ink-fill-strong text-foreground"
                      : "border-border-subtle bg-paper text-foreground hover:bg-paper/80",
                  )}
                >
                  <Plus aria-hidden className="size-4 shrink-0" />
                  <span className="truncate">
                    <Trans>Import</Trans>
                  </span>
                </button>

                <nav className="flex flex-col gap-4" aria-label={t`Installed packages`}>
                  {railGroups.map((group) => (
                    <div key={group.key} className="flex flex-col gap-1">
                      <SectionLabel className="px-2">{group.label}</SectionLabel>
                      <div className="flex flex-col gap-0.5">
                        {group.items.map((item) => (
                          <RailItemButton
                            key={item.key}
                            item={item}
                            active={sameManagerSelection(activeSelection, item.selection)}
                            onSelect={() => select(item.selection)}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </nav>
              </aside>

              <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-paper">{pane}</div>
            </div>
          </DialogContent>
        )}
      </Dialog>

      <BuiltinAgentFileDialog
        file={builtinFile}
        onClose={() => setBuiltinFile(null)}
        onEditCopy={canEditSpace && projectTree ? copyBuiltin : undefined}
      />

      {diffTarget ? (
        <SavedDiffDialog
          projectId={projectId}
          pkg={diffTarget.pkg}
          saveId={diffStatus?.saveId ?? null}
          change={diffTarget.change}
          documentId={documentOf(diffTarget.pkg.level, diffTarget.change.path)}
          compareWith={diffTarget.compareWith}
          upstreamCommit={diffImportInfo?.commit ?? null}
          onClose={() => setDiffTarget(null)}
        />
      ) : null}
    </>
  );
}

function RailItemButton({
  item,
  active,
  onSelect,
}: {
  item: RailItem;
  active: boolean;
  onSelect: () => void;
}) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "page" : undefined}
      className={cn(
        "focus-ring flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors",
        active
          ? "bg-ink-fill-strong text-foreground"
          : "text-foreground hover:bg-ink-fill-strong/50",
      )}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.label}</span>
          {item.indicator === "error" ? (
            <>
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-destructive" />
              <span className="sr-only">
                <Trans>Has errors</Trans>
              </span>
            </>
          ) : item.indicator === "unsaved" ? (
            <>
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" />
              <span className="sr-only">
                <Trans>Unsaved changes</Trans>
              </span>
            </>
          ) : null}
        </span>
        <span className="block truncate text-xs text-muted-foreground">{item.subtitle}</span>
      </span>
    </button>
  );
}
