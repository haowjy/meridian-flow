import type { WorkHandle } from "@meridian/contracts";
import { matchDocumentPath } from "@meridian/contracts";
import {
  type Address,
  hiddenEntry,
  parseToolAddress,
  sameMount,
  searchableProsePath,
  UNFILED_ROOT,
} from "@meridian/contracts/address";
import {
  type ProjectContextTreeScheme,
  parseDocumentFilename,
  readSegment,
  renderFilename,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import type { TreeDirectory, TreeFile } from "@/core/project-tree/tree-view";
import {
  folderReferenceForEntry,
  locationOf,
  normalizeReferenceName,
  type ReferenceKind,
  type ReferenceRow,
  type ReferenceSourceView,
  type ReferenceTerminalRow,
  rankReferenceRows,
  referenceRowForFile,
  referenceRowForFolder,
} from "./reference-policy";
import {
  createSuggestionDriverCore,
  type SuggestionDriver,
  type SuggestionTriggerRange,
} from "./suggestion-driver";
import type {
  InternalSuggestionGeneration,
  InternalSuggestionSession,
} from "./suggestion-menu-store";

export type ReferenceCatalogPort = {
  subscribe: (listener: () => void) => () => void;
  status: (sourceId: string) => "loading" | "ready" | "error";
  read: (sourceId: string) => ReferenceSourceView | null;
  /** Each note's current aliases, by document id; a refresh notifies subscribers when it lands. */
  aliases: () => ReadonlyMap<string, readonly string[]>;
  refreshAliases: () => void;
  /** Documents opened lately in this Space, most recent first, without the one being edited. */
  recent: () => readonly string[];
};

export type ReferenceWork = { sourceId: string; name: string; handle: WorkHandle };

export type ReferenceBrowserMeta = {
  incomplete: boolean;
  loadFailed: boolean;
  containerLabel: string | null;
  containerScheme: ProjectContextTreeScheme | null;
  /** Every row is in one folder: the writer opened it or typed its path. */
  inFolder: boolean;
  onBack: (() => void) | null;
};

export type LinkAheadRow = {
  kind: "link-ahead";
  rowId: "link-ahead";
  label: string;
  uri: string;
};

export type ReferenceMenuRow = ReferenceRow | LinkAheadRow;

export type ReferenceBrowserOpenContext = Readonly<{
  warmSources: readonly string[];
  works: readonly ReferenceWork[];
  referenceKinds?: readonly ReferenceKind[];
  unfiledLabel?: string;
}>;

export type ReferenceBrowserController = SuggestionDriver<
  never,
  ReferenceMenuRow,
  ReferenceBrowserMeta
>;

export type ReferenceBrowserOptions = {
  catalog: ReferenceCatalogPort;
  openContext: () => ReferenceBrowserOpenContext | null;
  label: () => string;
  onSelect: (input: { row: ReferenceTerminalRow; triggerRange: SuggestionTriggerRange }) => void;
  onCompleteSegment: (input: { prefix: string; triggerRange: SuggestionTriggerRange }) => void;
  linkAhead?: (name: string) => { uri: string } | null;
  onLinkAhead?: (input: { row: LinkAheadRow; triggerRange: SuggestionTriggerRange }) => void;
};

type ContainerRow = Extract<ReferenceRow, { kind: "source" | "folder" | "authority" }>;

const UNFILED_PATH = `/${UNFILED_ROOT}`;

export function createReferenceBrowserController(
  options: ReferenceBrowserOptions,
): ReferenceBrowserController {
  const { menu, lifecycle } = createSuggestionDriverCore<ReferenceMenuRow, ReferenceBrowserMeta>();
  let identity: InternalSuggestionGeneration | null = null;
  let openContext: ReferenceBrowserOpenContext | null = null;
  let query = "";
  let triggerRange = { from: 0, to: 0 };
  let rows: readonly ReferenceMenuRow[] = [];
  let searchText = "";
  let incomplete = false;
  let loadFailed = false;
  let activeContainer: ContainerRow | null = null;
  let containerLabel: string | null = null;
  let containerScheme: ProjectContextTreeScheme | null = null;
  let inFolder = false;
  let settled = false;
  let unsubscribe: (() => void) | null = null;
  let requestExit: (() => void) | null = null;
  let anchorRect: () => DOMRect | null = () => null;
  let lastText = "";

  const goBack = (): void => {
    if (!identity) return;
    const context = options.openContext() ?? openContext;
    const prefix = parentWriterPathOf(activeContainer, options.catalog, context?.unfiledLabel);
    options.onCompleteSegment({ prefix, triggerRange });
  };

  const meta = (): ReferenceBrowserMeta => ({
    incomplete,
    loadFailed,
    containerLabel,
    containerScheme,
    inFolder,
    onBack: inFolder ? goBack : null,
  });

  const session = (): InternalSuggestionSession<ReferenceMenuRow, ReferenceBrowserMeta> => ({
    items: rows,
    keepOpenWhenEmpty: true,
    rowId: (row) => row.rowId,
    defaultActive: (row) => row.kind !== "link-ahead",
    query: searchText,
    anchorRect,
    label: options.label(),
    meta: meta(),
    choose: chooseRow,
    dismiss,
  });

  const project = (): readonly ReferenceMenuRow[] => {
    const context = options.openContext() ?? openContext;
    if (!context) return [];
    const { warmSources, works, referenceKinds, unfiledLabel } = context;

    const withoutAt = query.startsWith("@") ? query.slice(1) : query;
    const pathQuery = withoutAt.startsWith("/") ? withoutAt.slice(1) : withoutAt;

    const containerSourceIds = [...warmSources];
    for (const work of works) {
      if (!containerSourceIds.includes(work.sourceId)) containerSourceIds.push(work.sourceId);
    }

    const homeView = pathQuery.startsWith("~/")
      ? containerSourceIds
          .map((id) => options.catalog.read(id))
          .find((view) => view?.source.scheme === "home")
      : undefined;
    const matchPathQuery = homeView
      ? `${sourceRootLabel(homeView)}/${pathQuery.slice(2)}`
      : pathQuery;
    const lowerMatchQuery = matchPathQuery.toLocaleLowerCase();

    activeContainer = matchPathQuery.includes("/")
      ? (rootRows(containerSourceIds, works, options.catalog, referenceKinds, unfiledLabel, true)
          .filter(
            (row): row is ContainerRow =>
              (row.kind === "source" || row.kind === "folder" || row.kind === "authority") &&
              lowerMatchQuery.startsWith(row.action.writerPath.toLocaleLowerCase()),
          )
          .sort(
            (a, b) =>
              b.action.writerPath.length - a.action.writerPath.length ||
              containerPrecedence(a, options.catalog) - containerPrecedence(b, options.catalog),
          )[0] ?? null)
      : null;

    // Only non-space mounts whose tree hasn't loaded yet fall back to address parsing.
    const fallbackAddress =
      !activeContainer && pathQuery.includes("/") ? parseToolAddress(pathQuery) : null;
    const unloadedNamespace =
      fallbackAddress && fallbackAddress.mount.kind !== "space" ? fallbackAddress : null;
    const namespaceSource = unloadedNamespace
      ? namespaceSourceOf(unloadedNamespace, containerSourceIds, works, options.catalog)
      : undefined;
    const fallbackAt = unloadedNamespace ? sourcePathOf(unloadedNamespace) : null;

    const targetSource = activeContainer?.action.sourceId ?? namespaceSource;
    if (targetSource) {
      const status = options.catalog.status(targetSource);
      loadFailed = status === "error";
      incomplete = status === "loading";
    } else if (warmSources.length === 0) {
      const status = options.catalog.status("");
      loadFailed = status === "error";
      incomplete = status === "loading";
    } else {
      loadFailed = warmSources.some((id) => options.catalog.status(id) === "error");
      incomplete =
        !loadFailed && warmSources.some((id) => options.catalog.status(id) === "loading");
    }

    const candidates = activeContainer
      ? drilledRows(
          activeContainer.action.sourceId,
          activeContainer.action.containerId,
          options.catalog,
          referenceKinds,
          unfiledLabel,
        )
      : namespaceSource
        ? []
        : rootRows(warmSources, works, options.catalog, referenceKinds, unfiledLabel);

    searchText = activeContainer
      ? matchPathQuery.slice(activeContainer.action.writerPath.length)
      : pathQuery;
    const hasSearch = searchText.length > 0 && fallbackAt?.path !== "";
    inFolder = activeContainer !== null || namespaceSource !== undefined;
    containerLabel = hasSearch ? null : (activeContainer?.label ?? null);
    containerScheme =
      !hasSearch && !activeContainer && fallbackAt?.path === "" ? fallbackAt.scheme : null;

    const ranked = rankReferenceRows(candidates, searchText, {
      kinds: referenceKinds,
      aliases: options.catalog.aliases(),
      recentDocumentIds: options.catalog.recent(),
    });
    const ahead =
      options.linkAhead && !activeContainer && !namespaceSource && !withoutAt.startsWith("/")
        ? linkAheadRow(searchText, ranked, options.linkAhead)
        : null;
    const mention =
      activeContainer && !hasSearch && foldersMentionable(referenceKinds)
        ? folderMentionRow(
            activeContainer.action.sourceId,
            activeContainer.action.containerId,
            options.catalog,
            unfiledLabel,
          )
        : null;
    return [...(mention ? [mention] : []), ...ranked, ...(ahead ? [ahead] : [])];
  };

  const publish = (
    candidate: InternalSuggestionGeneration,
    selection: "reset" | "preserve-active",
  ): boolean => {
    rows = project();
    return lifecycle.update(candidate, session(), selection);
  };

  const advance = (): InternalSuggestionGeneration | null => {
    if (!identity) return null;
    identity = lifecycle.nextGeneration(identity.sessionId);
    return identity;
  };

  function chooseRow(row: ReferenceMenuRow): void {
    if (row.kind === "link-ahead") {
      if (settled || !identity) return;
      settled = true;
      options.onLinkAhead?.({ row, triggerRange });
      requestExit?.();
      return;
    }
    if (row.kind !== "file" && row.kind !== "folder-mention") {
      options.onCompleteSegment({ prefix: row.action.writerPath, triggerRange });
      return;
    }
    if (settled || !identity) return;
    settled = true;
    options.onSelect({ row, triggerRange });
    requestExit?.();
  }

  function dismiss(): void {
    if (!identity || settled) return;
    settled = true;
    requestExit?.();
  }

  return {
    menu,
    start(frame) {
      const context = options.openContext();
      if (!context) return frame.requestExit();
      options.catalog.refreshAliases();
      unsubscribe?.();
      requestExit = frame.requestExit;
      anchorRect = frame.anchorRect;
      lastText = frame.text;
      openContext = context;
      query = frame.query;
      triggerRange = frame.triggerRange;
      settled = false;
      rows = project();
      identity = lifecycle.open(session());
      unsubscribe = options.catalog.subscribe(() => {
        if (!identity) return;
        publish(identity, "preserve-active");
      });
    },
    update(frame) {
      if (!identity) return;
      requestExit = frame.requestExit;
      anchorRect = frame.anchorRect;
      triggerRange = frame.triggerRange;
      if (frame.text === lastText) return;
      lastText = frame.text;
      query = frame.query;
      options.catalog.refreshAliases();
      const candidate = advance();
      if (candidate) publish(candidate, "reset");
    },
    exit() {
      unsubscribe?.();
      unsubscribe = null;
      requestExit = null;
      const closing = identity;
      identity = null;
      openContext = null;
      activeContainer = null;
      rows = [];
      settled = true;
      if (closing) lifecycle.close(closing);
    },
  };
}

function withTrailingSlash(prefix: string): string {
  return prefix.endsWith("/") ? prefix : `${prefix}/`;
}

function sourceRootLabel(view: ReferenceSourceView): string {
  if (view.source.authority.kind === "project") return "";
  if (view.source.authority.kind === "work" && view.source.ownerLabel) {
    return view.source.ownerLabel;
  }
  return view.tree.root.name;
}

function containerWriterPath(
  view: ReferenceSourceView,
  entry: TreeDirectory,
  unfiledLabel?: string,
): string {
  if (entry.entryId === view.tree.root.entryId) {
    const root = sourceRootLabel(view);
    return root ? withTrailingSlash(root) : "";
  }
  if (
    view.source.scheme === "space" &&
    (entry.path === UNFILED_PATH || entry.path.startsWith(`${UNFILED_PATH}/`))
  ) {
    const root =
      unfiledLabel ??
      (entry.path === UNFILED_PATH ? entry.name : (UNFILED_ROOT.split("/").pop() ?? ""));
    const rest = entry.path
      .slice(UNFILED_PATH.length)
      .split("/")
      .filter((segment) => segment && !hiddenEntry(segment));
    return withTrailingSlash([root, ...rest].join("/"));
  }
  const root = sourceRootLabel(view);
  const segments = entry.path.split("/").filter((segment) => segment && !hiddenEntry(segment));
  const full = root ? [root, ...segments] : segments;
  return full.length > 0 ? withTrailingSlash(full.join("/")) : "";
}

/** When a Space folder shares a built-in area's label (e.g. "Unfiled", "Uploads"), the Space folder wins. */
function containerPrecedence(row: ContainerRow, catalog: ReferenceCatalogPort): number {
  if (row.kind === "folder") {
    const view = catalog.read(row.action.sourceId);
    const entry = row.action.containerId ? view?.tree.entry(row.action.containerId) : null;
    if (
      view?.source.scheme === "space" &&
      entry &&
      entry.path !== UNFILED_PATH &&
      !entry.path.startsWith(`${UNFILED_PATH}/`)
    ) {
      return 0;
    }
    return 1;
  }
  return row.kind === "authority" ? 1 : 2;
}

function parentWriterPathOf(
  container: ContainerRow | null,
  catalog: ReferenceCatalogPort,
  unfiledLabel?: string,
): string {
  if (container?.kind !== "folder" || !container.action.containerId) return "";
  const view = catalog.read(container.action.sourceId);
  if (!view) return "";
  const entry = view.tree.entry(container.action.containerId);
  if (!entry?.parentId) return "";
  if (entry.parentId === view.tree.root.entryId) {
    return containerWriterPath(view, view.tree.root, unfiledLabel);
  }
  const parent = view.tree.entry(entry.parentId);
  if (parent?.kind !== "dir" || !listed(parent)) return "";
  return containerWriterPath(view, parent, unfiledLabel);
}

function rootRows(
  sourceIds: readonly string[],
  works: readonly ReferenceWork[],
  catalog: ReferenceCatalogPort,
  kinds?: readonly ReferenceKind[],
  unfiledLabel?: string,
  includeEmpty = false,
): ReferenceRow[] {
  const rows: ReferenceRow[] = [];
  for (const sourceId of sourceIds) {
    const view = catalog.read(sourceId);
    if (!view) continue;
    const populated = includeEmpty ? null : populatedContainers(view, catalog, kinds);
    const sourceRow = rowForSource(view, unfiledLabel);
    if (sourceRow && (!populated || populated.has(view.tree.root.entryId))) rows.push(sourceRow);
    appendDescendants(rows, view, view.tree.root.entryId, populated, unfiledLabel);
  }
  for (const work of works) {
    const view = catalog.read(work.sourceId);
    if (
      !includeEmpty &&
      view &&
      catalog.status(work.sourceId) === "ready" &&
      populatedContainers(view, catalog, kinds).size === 0
    )
      continue;
    rows.push(rowForWork(work, catalog));
  }
  return rows;
}

function appendDescendants(
  rows: ReferenceRow[],
  view: ReferenceSourceView,
  parentId: string,
  populated: ReadonlySet<string> | null,
  unfiledLabel?: string,
): void {
  for (const entry of view.tree.children(parentId)) {
    const row = listed(entry) ? rowForEntry(view, entry, unfiledLabel) : null;
    if (row && (entry.kind === "file" || !populated || populated.has(entry.entryId)))
      rows.push(row);
    // Only folders on the way to something listable are worth walking.
    if (
      entry.kind === "dir" &&
      (searchableProsePath(writerPath(entry.path)) || UNFILED_PATH.startsWith(`${entry.path}/`))
    )
      appendDescendants(rows, view, entry.entryId, populated, unfiledLabel);
  }
}

/** The path as the sidebar shows it: Unfiled is an area of its own, not a hidden folder. */
function writerPath(path: string): string {
  return path === UNFILED_PATH || path.startsWith(`${UNFILED_PATH}/`)
    ? path.slice(UNFILED_PATH.length)
    : path;
}

/** Writer search's rule: dot folders stay out, except notes in `.context` and the Unfiled area root. */
function listed(entry: TreeFile | TreeDirectory): boolean {
  if (entry.kind === "dir" && entry.path === UNFILED_PATH) return true;
  const path = writerPath(entry.path);
  if (entry.kind === "file") return searchableProsePath(path);
  return path !== "" && !hiddenEntry(path);
}

function contextFolder(entry: TreeFile | TreeDirectory): entry is TreeDirectory {
  return entry.kind === "dir" && readSegment(entry.name).name === ".context";
}

function drilledRows(
  sourceId: string,
  containerId: string | undefined,
  catalog: ReferenceCatalogPort,
  kinds?: readonly ReferenceKind[],
  unfiledLabel?: string,
): ReferenceRow[] {
  const view = catalog.read(sourceId);
  if (!view) return [];
  const populated = populatedContainers(view, catalog, kinds);
  const targetId = containerId ?? view.tree.root.entryId;
  // A folder's notes are listed with it, not behind its hidden `.context` folder.
  const entries = view.tree
    .children(targetId)
    .flatMap((entry) => (contextFolder(entry) ? view.tree.children(entry.entryId) : [entry]));
  return entries.flatMap((entry) => {
    if (!listed(entry) || (entry.kind !== "file" && !populated.has(entry.entryId))) return [];
    const row = rowForEntry(view, entry, unfiledLabel);
    return row ? [row] : [];
  });
}

function foldersMentionable(kinds: readonly ReferenceKind[] | undefined): boolean {
  return !kinds || kinds.includes("folder");
}

function folderMentionRow(
  sourceId: string,
  containerId: string | undefined,
  catalog: ReferenceCatalogPort,
  unfiledLabel?: string,
): Extract<ReferenceRow, { kind: "folder-mention" }> | null {
  const view = catalog.read(sourceId);
  if (!view) return null;
  const entry = view.tree.entry(containerId ?? view.tree.root.entryId);
  if (entry?.kind !== "dir") return null;
  const row = referenceRowForFolder(entry, view.source);
  if (!row) return null;
  if (view.source.scheme === "space" && entry.path === UNFILED_PATH) {
    const label = unfiledLabel ?? entry.name;
    return {
      ...row,
      label,
      location: "",
      action: { type: "select", reference: { ...row.action.reference, label } },
    };
  }
  return row;
}

function namespaceSourceOf(
  parsed: Address,
  sourceIds: readonly string[],
  works: readonly ReferenceWork[],
  catalog: ReferenceCatalogPort,
): string | undefined {
  const views = sourceIds.flatMap((id) => {
    const view = catalog.read(id);
    return view ? [view] : [];
  });
  const { mount } = parsed;
  if (mount.kind === "scratch" && mount.owner?.kind === "work") {
    const { workHandle } = mount.owner;
    return works.find((work) => work.handle === workHandle)?.sourceId;
  }
  const scheme = sourcePathOf(parsed)?.scheme;
  const candidates = views.filter(({ source }) => source.scheme === scheme);
  if ((mount.kind === "scratch" && mount.owner) || (mount.kind === "uploads" && mount.chatRef)) {
    return candidates.find(({ tree }) => {
      const root = parseToolAddress(tree.root.uri);
      return root && sameMount(root.mount, mount);
    })?.source.id;
  }
  if (mount.kind === "scratch") {
    return (
      candidates.find(({ source }) => source.authority.kind === "lineage")?.source.id ??
      candidates.find(({ source }) => source.authority.kind === "work")?.source.id
    );
  }
  return candidates[0]?.source.id;
}

function populatedContainers(
  view: ReferenceSourceView,
  catalog: ReferenceCatalogPort,
  kinds?: readonly ReferenceKind[],
): Set<string> {
  const { tree, source } = view;
  const populated = new Set<string>();
  const ids = tree.descendants(tree.root.entryId);
  if (catalog.status(source.id) !== "ready") {
    populated.add(tree.root.entryId);
    for (const id of ids) if (tree.entry(id)?.kind === "dir") populated.add(id);
    return populated;
  }
  const folders = foldersMentionable(kinds);
  for (const id of ids) {
    const entry = tree.entry(id);
    // Only what browsing shows can make a folder worth opening.
    if (!entry || !listed(entry)) continue;
    let parentId: string | undefined;
    if (entry.kind === "dir") {
      if (!folders || !folderReferenceForEntry(entry, source)) continue;
      parentId = entry.entryId;
    } else {
      const row = referenceRowForFile(entry, source);
      if (!row || (kinds && !kinds.includes(row.fileKind))) continue;
      parentId = entry.parentId;
    }
    while (parentId && !populated.has(parentId)) {
      populated.add(parentId);
      const parent = tree.entry(parentId);
      parentId = parent?.parentId ?? undefined;
    }
  }
  return populated;
}

function rowForWork(
  work: ReferenceWork,
  catalog: ReferenceCatalogPort,
): Extract<ReferenceRow, { kind: "authority" }> {
  const view = catalog.read(work.sourceId);
  return {
    kind: "authority",
    authorityKind: "work",
    rowId: `authority:${work.sourceId}`,
    label: work.name,
    location: "",
    matchAliases: [work.handle],
    action: {
      type: "navigate",
      writerPath: withTrailingSlash(work.name),
      sourceId: work.sourceId,
      ...(view ? { containerId: view.tree.root.entryId } : {}),
    },
  };
}

function rowForSource(view: ReferenceSourceView, unfiledLabel?: string): ReferenceRow | null {
  const { source, tree } = view;
  const writerPath = containerWriterPath(view, tree.root, unfiledLabel);
  if (!writerPath) return null;
  return {
    kind: "source",
    rowId: `source:${source.id}`,
    label: tree.root.name,
    location: source.ownerLabel,
    matchAliases: [source.scheme],
    action: {
      type: "navigate",
      writerPath,
      sourceId: source.id,
      containerId: tree.root.entryId,
    },
  };
}

function rowForEntry(
  view: ReferenceSourceView,
  entry: TreeFile | TreeDirectory,
  unfiledLabel?: string,
): ReferenceRow | null {
  if (entry.kind === "file") return referenceRowForFile(entry, view.source);
  const reference = folderReferenceForEntry(entry, view.source);
  if (!reference) return null;
  const isUnfiled = view.source.scheme === "space" && entry.path === UNFILED_PATH;
  return {
    kind: "folder",
    rowId: `folder:${view.source.id}:${entry.entryId}`,
    label: isUnfiled ? (unfiledLabel ?? entry.name) : entry.name,
    ...(entry.suffix ? { suffix: entry.suffix } : {}),
    location: isUnfiled ? "" : locationOf(entry.path),
    matchAliases: isUnfiled ? [entry.name] : [],
    action: {
      type: "navigate",
      writerPath: containerWriterPath(view, entry, unfiledLabel),
      sourceId: view.source.id,
      containerId: entry.entryId,
    },
  };
}

function linkAheadRow(
  search: string,
  ranked: readonly ReferenceRow[],
  linkAhead: NonNullable<ReferenceBrowserOptions["linkAhead"]>,
): LinkAheadRow | null {
  const name = search.trim();
  if (!name) return null;
  const typed = parseDocumentFilename(name);
  const named = matchDocumentPath(
    ranked.filter((row) => row.kind === "file"),
    normalizeReferenceName(name),
    (row) => normalizeReferenceName(row.label),
  );
  if (named) return null;
  const target = linkAhead(name);
  return target
    ? {
        kind: "link-ahead",
        rowId: "link-ahead",
        label: typed.ok ? renderFilename(typed.value.name, typed.value.extension) : name,
        uri: target.uri,
      }
    : null;
}
