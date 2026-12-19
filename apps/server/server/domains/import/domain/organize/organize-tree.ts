import type { ImportArea } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import {
  entrySegment,
  proseName,
  renderFilename,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import { shownName, suffixesInArrival } from "@meridian/project-tree";
import type { ImportEntry, ImportRecord } from "../../ports/import-repository.js";
import type { ImportPlacement } from "../placement.js";
import { type PlannedNode, planWithDerivedIds } from "../plan.js";

export type DestinationSnapshot = {
  area: ImportArea;
  folderId: string | null;
  uri: string;
  fellBack: boolean;
  children: readonly { id: string; kind: "folder" | "file"; name: string }[];
};

export type OrganizedTree = {
  nodes: PlannedNode[];
  placement: ImportPlacement;
};

function effectiveNode(node: PlannedNode, entries: ReadonlyMap<string, ImportEntry>): PlannedNode {
  const entry = entries.get(node.id);
  if (!entry) return node;
  if (node.kind === "docx") {
    if (entry.reason === "kept_as_file")
      return {
        ...node,
        kind: "binary",
        filetype: "docx",
        extension: "docx",
        filename: `${node.name}.docx`,
      };
    return { ...node, kind: "note", filetype: "markdown" };
  }
  if (node.kind === "epub") {
    if (entry.reason === "kept_as_file")
      return {
        ...node,
        kind: "binary",
        filetype: "binary",
        extension: "epub",
        filename: `${node.name}.epub`,
      };
    return { ...node, kind: "folder", filetype: "markdown", extension: "", filename: node.name };
  }
  return node;
}

export async function buildOrganizedTree(input: {
  record: ImportRecord;
  entries: readonly ImportEntry[];
  destinations: readonly DestinationSnapshot[];
  fixed?: ImportPlacement;
}): Promise<OrganizedTree> {
  if (!input.record.projectId) throw new Error("Import project is unavailable");
  const parsed = parseToolAddress(input.record.destinationUri);
  const source = parsed && sourcePathOf(parsed);
  if (!source) throw new Error("Import destination is invalid");
  const files = input.entries.flatMap((entry) =>
    entry.kind === "file" && entry.receipt && entry.state !== "failed"
      ? [{ entryId: entry.entryId, ...entry.selection, ...entry.receipt }]
      : [],
  );
  const entriesById = new Map(input.entries.map((entry) => [entry.id, entry]));
  const nodes = (
    await planWithDerivedIds(
      {
        importId: input.record.id,
        destination: { folderUri: input.record.destinationUri },
        roots: input.record.roots,
        folders: input.entries.flatMap((entry) =>
          entry.kind === "folder" && !entry.selection.derivedFrom
            ? [{ rootId: entry.selection.rootId, path: entry.selection.path }]
            : [],
        ),
        derivedFolders: input.entries.flatMap((entry) =>
          entry.kind === "folder" &&
          entry.selection.derivedFrom &&
          entry.selection.derivedRole === "epub_folder" &&
          entry.selection.derivedParentId !== undefined &&
          entry.selection.derivedOrder !== undefined
            ? [
                {
                  rootId: entry.selection.rootId,
                  path: entry.selection.path,
                  derivedFrom: entry.selection.derivedFrom,
                  derivedRole: "epub_folder" as const,
                  derivedParentId: entry.selection.derivedParentId,
                  derivedOrder: entry.selection.derivedOrder,
                  derivedName:
                    entry.selection.derivedName ?? entry.selection.path.split("/").at(-1) ?? "",
                },
              ]
            : [],
        ),
        unreadable: input.entries.flatMap((entry) =>
          entry.kind === "unreadable"
            ? [
                {
                  rootId: entry.selection.rootId,
                  path: entry.selection.path,
                  reason: entry.selection.reasonParams?.readReason,
                },
              ]
            : [],
        ),
        entries: files,
      },
      { projectId: input.record.projectId },
      input.record.folderId,
    )
  ).map((node) => effectiveNode({ ...node, area: node.area ?? "space" }, entriesById));
  const plannedFolders = new Set(
    nodes.filter((node) => node.kind === "folder").map((node) => node.id),
  );
  const destinations = new Map(
    input.destinations.map((destination) => [destination.area, destination]),
  );
  const parentKey = (area: string, id: string | null) => JSON.stringify([area, id]);
  const arrivals = new Map<string, { id: string; name: string }[]>();
  for (const destination of input.destinations)
    arrivals.set(
      parentKey(destination.area, destination.folderId),
      destination.children.map(({ id, name }) => ({ id, name })),
    );
  for (const node of nodes) {
    if (node.state === "planned" && node.kind === "folder" && node.area)
      arrivals.set(parentKey(node.area, node.id), []);
  }
  const topLevel = new Set<string>();
  for (const node of nodes) {
    if (node.state !== "planned" || !node.area) continue;
    if (!node.parentId || !plannedFolders.has(node.parentId)) {
      const destination = destinations.get(node.area);
      if (!destination) throw new Error(`Import tree has no destination for ${node.area}`);
      node.parentId = destination.folderId;
      topLevel.add(node.id);
    }
    const siblings = arrivals.get(parentKey(node.area, node.parentId));
    if (!siblings) throw new Error(`Import tree has no sibling group for ${node.id}`);
    // A converted chapter (DOCX, EPUB, `.txt`) is Markdown now, and its name says so.
    node.filename =
      node.kind === "folder"
        ? node.name
        : node.kind === "note"
          ? proseName(renderFilename(node.name, node.extension))
          : renderFilename(node.name, node.extension);
    const kind = node.kind === "folder" ? "folder" : node.kind === "binary" ? "file" : "document";
    siblings.push({ id: node.id, name: shownName(kind, node.filename) });
  }
  const suffixes = new Map(
    [...arrivals.values()].flatMap((siblings) => [...suffixesInArrival(siblings)]),
  );
  const topLevelSegments: Record<string, string> = {};
  for (const node of nodes) {
    if (node.state !== "planned") continue;
    const suffix = suffixes.get(node.id);
    const planned = topLevel.has(node.id) ? input.fixed?.topLevelSegments[node.id] : undefined;
    const segment = planned ?? entrySegment(node.filename, suffix);
    if (segment !== node.filename) node.segment = segment;
    if (topLevel.has(node.id)) topLevelSegments[node.id] = segment;
  }
  if (nodes.some((node) => node.state === "planned" && !node.area))
    throw new Error("Import tree has a node without an area");
  if (nodes.some((node) => node.state === "planned" && node.area && !destinations.has(node.area)))
    throw new Error("Import tree has no destination for an area");
  return {
    nodes,
    placement: {
      destinations: input.destinations.map(({ children: _, ...destination }) => destination),
      topLevelSegments,
    },
  };
}
