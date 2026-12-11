import { agentsFileOf, agentsLocationOf } from "@meridian/contracts/agents";
import { sourceAddress } from "@meridian/contracts/protocol";

export type DefinitionKind = "agent" | "skill";

export type DefinitionTarget = {
  kind: DefinitionKind;
  slug: string;
  level: "project" | "user";
  levelPath: string;
  scheme: "space" | "home";
  treePath: string;
};

export function definitionTargetOf(scheme: string, path: string): DefinitionTarget | null {
  if (scheme !== "space" && scheme !== "home") return null;
  const at = agentsLocationOf(sourceAddress(scheme, path));
  if (!at) return null;
  const file = agentsFileOf(at.path);
  if (!file) return null;
  return {
    kind: file.kind,
    slug: file.slug,
    level: at.level,
    levelPath: at.path,
    scheme,
    treePath: path,
  };
}
