import { t } from "@lingui/core/macro";
import {
  type AgentPackageStatus,
  type AgentsLevel,
  agentPackageName,
  agentPackageOf,
} from "@meridian/contracts/agents";

export type PackageRef = { level: AgentsLevel; folder: string };

export function packageFolderOf(path: string): string {
  return agentPackageOf(path)?.folder ?? "";
}

export function packageLabel({ level, folder }: PackageRef): string {
  if (folder) return agentPackageName(folder);
  return level === "project" ? t`Custom (This Space)` : t`Custom (All my Spaces)`;
}

export { agentPackageName as importName };

export type PackageImportInfo = NonNullable<AgentPackageStatus["import"]>;

export function packageImportOf(status: AgentPackageStatus | undefined): PackageImportInfo | null {
  return status?.import ?? null;
}

export function packageTitleOf(
  pkg: PackageRef | AgentPackageStatus,
  status?: AgentPackageStatus,
): string {
  const resolved = status ?? ("state" in pkg ? pkg : undefined);
  const title = packageImportOf(resolved)?.title?.trim();
  if (title) return title;
  if (pkg.folder) return agentPackageName(pkg.folder);
  return pkg.level === "project" ? t`Custom (This Space)` : t`Custom (All my Spaces)`;
}

export const statusOf = (
  packages: readonly AgentPackageStatus[] | undefined,
  { level, folder }: PackageRef,
) => packages?.find((item) => item.level === level && item.folder === folder);

export function requiringPackageTitles(
  pkg: AgentPackageStatus | undefined,
  packages: readonly AgentPackageStatus[],
): string[] {
  return (
    pkg?.import?.requiredBy.map((folder) => {
      const ref = { level: pkg.level, folder };
      return packageTitleOf(ref, statusOf(packages, ref));
    }) ?? []
  );
}
