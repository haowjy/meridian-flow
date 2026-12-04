import { loroRoomName } from "@meridian/contracts/protocol";
import {
  childrenOf,
  type NodeKind,
  pathOf,
  ROOT,
  type TreeProjection,
  type TreeRecord,
  TreeWriter,
  type View,
} from "@meridian/project-tree";
import type { TreeListSession } from "@/core/tree-list/tree-list-session";
import {
  type DeleteStep,
  endWhenRestored,
  type GoneTreeEntry,
  type RestoreStep,
  rememberTreeStep,
  undoStep,
} from "./tree-undo";
import { LIVE_VERSION, type TreeVersion } from "./tree-version";
import type { TreeDestination, TreeView } from "./tree-view";

export class TreeActions {
  constructor(
    private readonly session: () => TreeListSession | null,
    private readonly actor: string,
    private readonly version: () => TreeVersion = () => LIVE_VERSION,
  ) {}

  private writable(): {
    writer: TreeWriter;
    session: TreeListSession;
    view: View;
    replay: () => TreeProjection;
  } {
    const session = this.session();
    if (!session) throw new Error("There is no tree list to change here.");
    const { doc } = session.getSnapshot();
    const { view } = this.version();
    const replay = () => session.replay(view);
    return {
      writer: new TreeWriter(doc, "local", (asked) => (asked === view ? replay() : null)),
      session,
      view,
      replay,
    };
  }

  undo(step: DeleteStep | RestoreStep): Promise<boolean> {
    const session = this.session();
    return session ? undoStep(session, step, this.actor) : Promise.resolve(false);
  }

  private parentOf(replay: TreeProjection, parentId: string): string {
    return replay.nodes.has(parentId) ? parentId : ROOT;
  }

  create(input: {
    parentId: string;
    name: string;
    index?: number;
    node?: string;
    provisional?: true;
    kind: Exclude<NodeKind, "file">;
    filetype?: string;
  }): { node: string; name: string; path: string | undefined } {
    const made = this.writable();
    const before = made.replay();
    const parent = this.parentOf(before, input.parentId);
    const record = made.writer.create(made.view, this.actor, {
      name: input.name,
      parent,
      ...(input.index === undefined ? {} : { index: input.index }),
      ...(input.node ? { node: input.node } : {}),
      ...(input.provisional ? { provisional: true as const } : {}),
      ...(input.kind === "folder"
        ? { kind: "folder" as const }
        : { kind: "document" as const, filetype: input.filetype ?? "markdown" }),
    });
    rememberTreeStep(made.session, { kind: "edit", ...stepOf(made.view, [record]) });
    return { node: record.node, name: record.name, path: this.pathOf(record.node) };
  }

  pathOf(node: string): string | undefined {
    const replay = this.writable().replay();
    const at = replay.nodes.get(node);
    return at ? pathOf(replay, at) : undefined;
  }

  rename(node: string, name: string, filetype?: string): { name: string } {
    const made = this.writable();
    const record = made.writer.rename(made.view, this.actor, node, name, filetype);
    rememberTreeStep(made.session, { kind: "edit", ...stepOf(made.view, [record]) });
    return { name: record.name };
  }

  move(node: string, parentId: string): void {
    this.moveAll([node], { parentId });
  }

  moveAll(nodes: readonly string[], to: TreeDestination): void {
    const made = this.writable();
    const replay = made.replay();
    const records = made.writer.moveAll(
      made.view,
      this.actor,
      nodes,
      this.parentOf(replay, to.parentId),
      to.position,
    );
    rememberTreeStep(made.session, { kind: "edit", ...stepOf(made.view, records) });
  }

  remove(nodes: readonly string[]): DeleteStep {
    const made = this.writable();
    const replay = made.replay();
    const records = made.writer.deleteAll(made.view, this.actor, nodes);
    const changed = stepOf(made.view, records);
    const root = loroRoomName({ kind: "tree", list: made.session.list });
    const gone = new Map<string, GoneTreeEntry>();
    for (const node of changed.nodes) {
      const at = replay.nodes.get(node);
      if (!at) continue;
      const siblings = childrenOf(replay, at.parent).map((child) => child.id);
      gone.set(node, {
        name: at.name,
        kind: at.kind === "folder" ? "folder" : "document",
        parent: at.parent === ROOT ? root : at.parent,
        after: siblings.slice(0, siblings.indexOf(node)).reverse(),
      });
    }
    const step: DeleteStep = { kind: "delete", ...changed, gone };
    rememberTreeStep(made.session, step);
    endWhenRestored(made.session, step);
    return step;
  }

  restore(nodes: readonly string[], into?: TreeDestination): { records: readonly TreeRecord[] } {
    const made = this.writable();
    const before = made.replay();
    const records: TreeRecord[] = [];
    made.writer.transact(() => {
      for (const node of nodes) records.push(made.writer.restore(made.view, this.actor, node));
    });
    if (into)
      records.push(
        ...made.writer.moveAll(
          made.view,
          this.actor,
          nodes,
          this.parentOf(made.replay(), into.parentId),
          into.position,
        ),
      );
    const step = stepOf(made.view, records);
    rememberTreeStep(made.session, {
      kind: "restore",
      ...step,
      name: before.nodes.get(step.nodes[0] ?? "")?.name ?? "",
    });
    return { records };
  }
}

function stepOf(view: View, records: readonly TreeRecord[]) {
  return {
    draft: view.draft,
    records: records.map((record) => record.id),
    nodes: [...new Set(records.map((record) => record.node))],
  };
}

export function folderPlacement(view: TreeView, path: string) {
  const folders = path.split("/").filter(Boolean);
  const missing: string[] = [];
  let found = view.findFolder(folders.join("/"));
  while (!found) {
    missing.unshift(folders.pop() as string);
    found = view.findFolder(folders.join("/"));
  }
  return { into: found.entryId, createFolders: missing };
}

export function makeFolders(view: TreeView, actions: TreeActions, path: string): string {
  const { into, createFolders } = folderPlacement(view, path);
  let parentId = into;
  for (const name of createFolders)
    parentId = actions.create({ parentId, name, kind: "folder" }).node;
  return parentId;
}
