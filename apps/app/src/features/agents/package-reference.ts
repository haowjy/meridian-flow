import { t } from "@lingui/core/macro";
import type { AgentPackageStatus, AgentsLevel } from "@meridian/contracts/agents";

export type PackageRef = { level: AgentsLevel; folder: string };

export function packageFolderOf(path: string): string {
  const [dir, name, ...rest] = path.split("/");
  return dir === "packages" && name && rest.length > 0 ? `packages/${name}/` : "";
}

export function packageLabel({ level, folder }: PackageRef): string {
  if (folder) return importName(folder);
  return level === "project" ? t`Custom (This Space)` : t`Custom (All my Spaces)`;
}

export const importName = (folder: string) => folder.replace(/^packages\//, "").replace(/\/$/, "");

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
  if (pkg.folder) return importName(pkg.folder);
  return pkg.level === "project" ? t`Custom (This Space)` : t`Custom (All my Spaces)`;
}

export const statusOf = (
  packages: readonly AgentPackageStatus[] | undefined,
  { level, folder }: PackageRef,
) => packages?.find((item) => item.level === level && item.folder === folder);
