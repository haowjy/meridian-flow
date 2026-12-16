import type { InspectImportRequest, InspectImportResponse } from "@meridian/contracts/agents";
import type { FetchedTree } from "../../ports/package-fetcher.js";
import { inspectTree, MANIFEST_PATH, normalizeTree, readManifest } from "../mars.js";
import { parseGithubUrl } from "./github-source.js";
import { buildImportFiles } from "./import-files.js";

type Review = Extract<InspectImportResponse, { ok: true }>;

export function importSource(
  tree: FetchedTree,
  request: { url?: string; hint?: InspectImportRequest["hint"] },
) {
  const location = request.url ? parseGithubUrl(request.url) : undefined;
  const explicitRef =
    location && location.segments.length > 0 ? (tree.ref ?? undefined) : undefined;
  const dialect = request.hint && "dialect" in request.hint ? request.hint.dialect : undefined;
  const pluginName = request.hint && "plugin" in request.hint ? request.hint.plugin : undefined;
  const hint = dialect ? { dialect } : undefined;
  const inspection = inspectTree(tree.files, hint);
  const plugins = inspection.plugins;
  const local = plugins.filter(({ entry, refused }) => entry.source.kind === "local" && !refused);
  const plugin = pluginName ? local.find(({ entry }) => entry.name === pluginName) : local[0];
  const rootOf = ({ entry }: (typeof plugins)[number]) =>
    entry.source.kind === "local"
      ? entry.source.path
          .split("/")
          .filter((part) => part && part !== ".")
          .join("/")
      : "";
  const inDirectory = (path: string, dir: string) => dir === "" || path.startsWith(`${dir}/`);
  const root = plugin ? rootOf(plugin) : "";
  const atRoot = (path: string) => (root && path ? `${root}/${path}` : root || path);
  const candidates = plugin?.items ?? inspection.items;
  const here = new Set(candidates.map(({ source_path }) => source_path));
  const ownRoots = candidates.flatMap(({ skill_root }) =>
    skill_root === undefined ? [] : [atRoot(skill_root)],
  );
  const otherPaths = new Set<string>();
  const otherRoots: string[] = [];
  const otherPlugins: string[] = [];
  if (plugin) {
    for (const sibling of local) {
      if (sibling === plugin) continue;
      const siblingRoot = rootOf(sibling);
      if (siblingRoot !== root) {
        if (siblingRoot && inDirectory(siblingRoot, root)) otherPlugins.push(siblingRoot);
        continue;
      }
      for (const { source_path, skill_root } of sibling.items ?? []) {
        if (here.has(source_path)) continue;
        otherPaths.add(atRoot(source_path));
        if (skill_root !== undefined) otherRoots.push(atRoot(skill_root));
      }
    }
  }
  const files = plugin
    ? Object.fromEntries(
        Object.entries(tree.files).flatMap(([path, bytes]) => {
          if (
            !inDirectory(path, root) ||
            otherPaths.has(path) ||
            otherPlugins.some((dir) => inDirectory(path, dir)) ||
            otherRoots.some(
              (dir) =>
                inDirectory(path, dir) &&
                !ownRoots.some((own) => own.length >= dir.length && inDirectory(path, own)),
            )
          )
            return [];
          return [[root ? path.slice(root.length + 1) : path, bytes]];
        }),
      )
    : tree.files;
  const upstream = location ? `github.com/${tree.repo}` : undefined;
  const subpath = tree.path || undefined;
  const contentPath = [subpath, root].filter(Boolean).join("/");
  const source = {
    name: location?.repo ?? tree.repo,
    url: upstream,
    requested_ref: explicitRef,
    resolved_commit: tree.commit,
    subpath,
  };
  // Mars normalizes plugins in marketplace context, but returns package-relative paths.
  const result = normalizeTree(tree.files, {
    hint,
    source,
    selection:
      inspection.kind === "marketplace"
        ? { plugins: plugin ? [plugin.entry.name] : [] }
        : undefined,
  });
  const normalized = result.packages[0]?.prepared;
  const rawManifest = files[MANIFEST_PATH];
  const name =
    normalized?.manifest?.reading.fields?.name ??
    (rawManifest && readManifest(new TextDecoder().decode(rawManifest)).fields?.name) ??
    plugin?.entry.name ??
    inspection.name ??
    location?.repo ??
    tree.repo;

  const descriptions = new Map(
    normalized?.definitions.map((file) => [
      file.source_path,
      file.reading.fields?.description ?? "",
    ]),
  );
  const reviewItems: Review["items"] = [];
  const leftOut: Review["leftOut"] = [];
  const items = candidates.filter(({ source_path }) => Object.hasOwn(files, source_path));
  for (const item of items) {
    if (item.kind === "command") {
      leftOut.push({ path: atRoot(item.source_path), reason: "command-not-run" });
    } else {
      reviewItems.push({
        kind: item.kind,
        name: item.slug,
        sourcePath: item.source_path,
        description: descriptions.get(item.source_path) ?? "",
      });
    }
  }
  for (const path of Object.keys(files)) {
    if (/(?:^|\/)hooks\/hooks\.(?:json|toml)$/.test(path)) {
      leftOut.push({ path: atRoot(path), reason: "hooks-not-run" });
    } else if (/(?:^|\/)(?:\.mcp\.json|mcp\/[^/]+\/mcp\.toml)$/.test(path)) {
      leftOut.push({ path: atRoot(path), reason: "mcp-not-run" });
    }
  }
  for (const { entry, refused } of plugins) {
    if (entry.name === pluginName && entry.name !== plugin?.entry.name) {
      leftOut.push({ path: entry.name, reason: refused ?? "plugin-not-in-tree" });
    }
  }
  reviewItems.sort((a, b) => Number(a.kind === "agent") - Number(b.kind === "agent"));
  return {
    name: name || tree.repo,
    upstream,
    subpath,
    explicitRef,
    plugin: plugin && {
      name: plugin.entry.name,
      content: upstream
        ? {
            url: upstream,
            commit: tree.commit,
            ...(contentPath && { subpath: contentPath }),
          }
        : undefined,
    },
    plugins: local.map(({ entry }) => ({
      name: entry.name,
      description: entry.description ?? "",
    })),
    dialect,
    items: reviewItems,
    pathInTree: atRoot,
    leftOut: [
      ...tree.dropped.filter(({ path }) => !location || inDirectory(path, root)),
      ...leftOut,
    ],
    translationFindings: Object.entries(normalized?.changes ?? {}).flatMap(([file, findings]) =>
      findings
        .filter(({ code }) => code === "field.restriction-lost")
        .map((finding) => ({
          file: atRoot(file),
          code: finding.code,
          severity: "warning" as const,
          path: finding.path,
          message: finding.message,
        })),
    ),
    build(selection?: readonly string[]) {
      const built = buildImportFiles({
        tree: files,
        inspection: { items },
        normalized,
        selection: selection ?? reviewItems.map(({ sourcePath }) => sourcePath),
      });
      return {
        ...built,
        dropped: built.dropped.map(({ path, reason }) => ({ path: atRoot(path), reason })),
      };
    },
  };
}
