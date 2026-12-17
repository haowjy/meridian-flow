import type { AgentFinding } from "@meridian/contracts/agents";
import type {
  Diagnostic,
  Effort,
  FieldDef,
  FieldShape,
  JsonValue,
  ToolCatalog,
} from "@meridian-flow/mars-schema";
import { loadedMars } from "@/lib/mars-schema";
import type { DefinitionKind, ReadableDefinitionReading } from "./definition-reading";

const catalogCache = new Map<DefinitionKind, readonly FieldDef[]>();
let toolCatalogCache: ToolCatalog | undefined;
let effortOptionsCache: readonly { value: Effort | "auto"; summary: string }[] | undefined;

export function definitionFieldCatalog(kind: DefinitionKind): readonly FieldDef[] {
  const cached = catalogCache.get(kind);
  if (cached) return cached;
  const mars = loadedMars();
  if (!mars) return [];
  const defs = mars.fieldCatalog(kind);
  catalogCache.set(kind, defs);
  return defs;
}

export function flowToolCatalog(): ToolCatalog | null {
  if (toolCatalogCache) return toolCatalogCache;
  const mars = loadedMars();
  if (!mars) return null;
  toolCatalogCache = mars.toolCatalog("meridian-flow");
  return toolCatalogCache;
}

export function flowEffortOptions(): readonly { value: Effort | "auto"; summary: string }[] {
  if (effortOptionsCache) return effortOptionsCache;
  const mars = loadedMars();
  if (!mars) return [];
  effortOptionsCache = mars.effortOptions("meridian-flow");
  return effortOptionsCache;
}

export function initialValueForShape(
  shape: FieldShape,
  defaultValue?: JsonValue | null,
): JsonValue {
  switch (shape.type) {
    case "bool":
      return typeof defaultValue === "boolean" ? defaultValue : false;
    case "enum":
      return typeof defaultValue === "string" ? defaultValue : (shape.values[0]?.value ?? "");
    case "string":
      return typeof defaultValue === "string" ? defaultValue : "";
    case "list":
      return [];
    case "map":
    case "object":
      return {};
    case "any":
      return "";
  }
}

export function partitionExtraFrontmatter(
  kind: DefinitionKind,
  reading: ReadableDefinitionReading,
  ownedKeys: ReadonlySet<string>,
): {
  catalog: readonly FieldDef[];
  catalogByKey: ReadonlyMap<string, FieldDef>;
  catalogRows: Array<{ def: FieldDef; value: JsonValue }>;
  unknownRows: Array<[string, JsonValue]>;
} {
  const catalog = definitionFieldCatalog(kind);
  const catalogByKey = new Map(catalog.map((def) => [def.key, def]));
  const valueByKey = new Map(reading.frontmatter);

  const catalogRows: Array<{ def: FieldDef; value: JsonValue }> = [];
  for (const def of catalog) {
    if (ownedKeys.has(def.key)) continue;
    if (!valueByKey.has(def.key)) continue;
    catalogRows.push({ def, value: valueByKey.get(def.key) as JsonValue });
  }

  const unknownRows: Array<[string, JsonValue]> = [];
  for (const [key, value] of reading.frontmatter) {
    if (ownedKeys.has(key) || catalogByKey.has(key)) continue;
    unknownRows.push([key, value]);
  }

  return { catalog, catalogByKey, catalogRows, unknownRows };
}

export function liveKeyDiagnostics(
  reading: ReadableDefinitionReading,
  key: string,
): {
  unknownDiagnostic: Diagnostic | undefined;
  retiredDiagnostic: Diagnostic | undefined;
} {
  let unknownDiagnostic: Diagnostic | undefined;
  let retiredDiagnostic: Diagnostic | undefined;
  for (const diag of reading.diagnostics) {
    if (String(diag.path[0]) !== key) continue;
    if (diag.code === "field.unknown" && !unknownDiagnostic) unknownDiagnostic = diag;
    else if (diag.code === "field.retired" && !retiredDiagnostic) retiredDiagnostic = diag;
  }
  return { unknownDiagnostic, retiredDiagnostic };
}

export function mergeLiveRowFindings(
  serverFindings: readonly AgentFinding[] | undefined,
  liveDiagnostics: readonly (Diagnostic | undefined)[],
  file: string,
): readonly AgentFinding[] | undefined {
  const extra: AgentFinding[] = [];
  for (const diag of liveDiagnostics) {
    if (!diag) continue;
    const alreadyPresent = serverFindings?.some(
      (item) => item.code === diag.code && item.path.join(".") === diag.path.join("."),
    );
    if (!alreadyPresent) {
      extra.push({
        file,
        code: diag.code,
        severity: diag.severity,
        path: diag.path,
        message: diag.message,
      });
    }
  }
  if (extra.length === 0) return serverFindings;
  return serverFindings ? [...serverFindings, ...extra] : extra;
}
