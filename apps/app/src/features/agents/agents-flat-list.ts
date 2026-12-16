import { t } from "@lingui/core/macro";
import {
  type AgentFileStatus,
  type AgentFiles,
  type AgentLevel,
  type AgentPackageStatus,
  type AgentsLevel,
  agentsFileOf,
  agentsLocationOf,
  agentsRootOf,
} from "@meridian/contracts/agents";
import {
  type ProjectContextTreeScheme,
  packageFileSegment,
  sourceAddress,
} from "@meridian/contracts/protocol";
import type { TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { findingSentence } from "./findings";
import { importName, packageFolderOf, packageTitleOf, statusOf } from "./package-reference";

export type FlatAgentRowState = "clean" | "last-good-error" | "unavailable" | "hidden";

export type FlatAgentRow = {
  key: string;
  kind: "agent" | "skill";
  slug: string;
  level: AgentLevel;
  scheme: ProjectContextTreeScheme | null;
  path: string;
  folder: string;
  packageTitle: string;
  treeFile: TreeFile | null;
  fileStatus: AgentFileStatus | null;
  pkgStatus: AgentPackageStatus | undefined;
  unsaved: boolean;
  state: FlatAgentRowState;
  hiddenBy: AgentLevel | null;
  errorMessages: string[];
  collisionLabel: string | null;
};

export function scopeLabelOf(level: AgentLevel): string {
  switch (level) {
    case "project":
      return t`This Space`;
    case "user":
      return t`All my Spaces`;
    case "builtin":
      return t`Built in`;
  }
}

export function hiddenBySentence(slug: string, by: AgentLevel): string {
  switch (by) {
    case "project":
      return t`Replaced by ${slug} in This Space`;
    case "user":
      return t`Replaced by ${slug} in All my Spaces`;
    case "builtin":
      return t`Replaced by ${slug} in Flow`;
  }
}

function fileNameOf(row: Pick<FlatAgentRow, "kind" | "path">): string {
  const parts = row.path.split("/").filter(Boolean);
  if (row.kind === "skill" && parts.length >= 2) {
    return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  }
  return parts[parts.length - 1] ?? row.path;
}

const LEVEL_ORDER: Record<AgentLevel, number> = {
  project: 0,
  user: 1,
  builtin: 2,
};

function makeRow({
  kind,
  slug,
  level,
  scheme,
  path,
  treeFile,
  fileStatus,
  files,
}: {
  kind: "agent" | "skill";
  slug: string;
  level: AgentLevel;
  scheme: ProjectContextTreeScheme | null;
  path: string;
  treeFile: TreeFile | null;
  fileStatus: AgentFileStatus | null;
  files: AgentFiles | null;
}): FlatAgentRow {
  const folder = level === "builtin" ? "" : packageFolderOf(path);
  const pkgStatus = level === "builtin" ? undefined : statusOf(files?.packages, { level, folder });
  const packageTitle = level === "builtin" ? t`Flow` : packageTitleOf({ level, folder }, pkgStatus);
  const relPath = level === "builtin" ? path : path.slice(folder.length);
  const fileErrors = (pkgStatus?.findings ?? []).filter(
    (finding) => finding.severity === "error" && finding.file === relPath,
  );
  const hasFileError = fileErrors.length > 0;
  const unsaved =
    level !== "builtin" &&
    (fileStatus?.change != null ||
      Boolean(
        pkgStatus?.changes.some((change) => change.path === path && change.change !== "deleted"),
      ) ||
      hasFileError ||
      (files !== null && fileStatus === null));

  let state: FlatAgentRowState = "clean";
  if (fileStatus?.unavailableReasons.length || (hasFileError && !fileStatus?.saved)) {
    state = "unavailable";
  } else if (hasFileError && fileStatus?.saved) {
    state = "last-good-error";
  } else if (fileStatus?.hiddenBy) {
    state = "hidden";
  }

  const errorMessages = [
    ...fileErrors.map(findingSentence),
    ...(fileStatus?.unavailableReasons ?? []),
  ];

  return {
    key: `${level}:${path}`,
    kind,
    slug,
    level,
    scheme,
    path,
    folder,
    packageTitle,
    treeFile,
    fileStatus,
    pkgStatus,
    unsaved,
    state,
    hiddenBy: fileStatus?.hiddenBy ?? null,
    errorMessages,
    collisionLabel: null,
  };
}

function collectLevelRows(
  level: AgentsLevel,
  tree: TreeView | null,
  statusByKey: Map<string, AgentFileStatus>,
  files: AgentFiles | null,
): FlatAgentRow[] {
  const { scheme } = agentsRootOf(level);
  if (tree) {
    const rows: FlatAgentRow[] = [];
    for (const file of tree.files()) {
      const at = agentsLocationOf(
        sourceAddress(scheme, packageFileSegment(file.path, file.filetype)),
      );
      if (!at || at.level !== level) continue;
      const parsed = agentsFileOf(at.path);
      if (!parsed) continue;
      const fileStatus = statusByKey.get(`${level}:${at.path}`) ?? null;
      rows.push(
        makeRow({
          kind: fileStatus?.kind ?? parsed.kind,
          slug: fileStatus?.slug ?? parsed.slug,
          level,
          scheme,
          path: at.path,
          treeFile: file,
          fileStatus,
          files,
        }),
      );
    }
    return rows;
  }

  return (files?.files ?? [])
    .filter((file) => file.level === level)
    .map((file) =>
      makeRow({
        kind: file.kind,
        slug: file.slug,
        level,
        scheme,
        path: file.path,
        treeFile: null,
        fileStatus: file,
        files,
      }),
    );
}

function allUnique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function assignCollisionLabels(rows: FlatAgentRow[]): void {
  const groups = new Map<string, FlatAgentRow[]>();
  for (const row of rows) {
    const key = row.slug.toLowerCase();
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }

  for (const group of groups.values()) {
    if (group.length < 2) continue;

    const fileNames = group.map((row) => fileNameOf(row));
    if (allUnique(fileNames)) {
      group.forEach((row, index) => {
        row.collisionLabel = fileNames[index] ?? null;
      });
      continue;
    }

    const titles = group.map((row) => row.packageTitle);
    if (allUnique(titles)) {
      group.forEach((row, index) => {
        row.collisionLabel = titles[index] ?? null;
      });
      continue;
    }

    const titleCounts = new Map<string, number>();
    for (const title of titles) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);

    const scopes = group.map((row) => scopeLabelOf(row.level));
    const scopeCounts = new Map<string, number>();
    for (const scope of scopes) scopeCounts.set(scope, (scopeCounts.get(scope) ?? 0) + 1);

    for (let i = 0; i < group.length; i += 1) {
      const row = group[i];
      if (!row) continue;
      const title = titles[i] ?? row.packageTitle;
      const scope = scopes[i] ?? scopeLabelOf(row.level);
      if ((titleCounts.get(title) ?? 0) === 1) {
        row.collisionLabel = title;
      } else if ((scopeCounts.get(scope) ?? 0) === 1) {
        row.collisionLabel = scope;
      } else if (row.folder) {
        row.collisionLabel = importName(row.folder);
      } else {
        row.collisionLabel = row.path;
      }
    }
  }
}

export function buildFlatAgentRows({
  files,
  projectTree,
  userTree,
}: {
  files: AgentFiles | null;
  projectTree: TreeView | null;
  userTree: TreeView | null;
}): FlatAgentRow[] {
  const statusByKey = new Map<string, AgentFileStatus>();
  for (const file of files?.files ?? []) {
    statusByKey.set(`${file.level}:${file.path}`, file);
  }

  const builtins = (files?.files ?? [])
    .filter((file) => file.level === "builtin")
    .map((file) =>
      makeRow({
        kind: file.kind,
        slug: file.slug,
        level: "builtin",
        scheme: null,
        path: file.path,
        treeFile: null,
        fileStatus: file,
        files,
      }),
    );

  const rows: FlatAgentRow[] = [
    ...collectLevelRows("project", projectTree, statusByKey, files),
    ...collectLevelRows("user", userTree, statusByKey, files),
    ...builtins,
  ];

  rows.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "agent" ? -1 : 1;
    const byName = a.slug.localeCompare(b.slug, undefined, { sensitivity: "base" });
    if (byName !== 0) return byName;
    const byLevel = LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level];
    if (byLevel !== 0) return byLevel;
    if (a.folder !== b.folder) {
      if (a.folder === "") return -1;
      if (b.folder === "") return 1;
      return a.folder.localeCompare(b.folder);
    }
    return a.path.localeCompare(b.path);
  });

  assignCollisionLabels(rows);
  return rows;
}
