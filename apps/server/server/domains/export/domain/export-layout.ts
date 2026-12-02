import {
  EXPORT_MARKER_FILENAME,
  EXPORT_WORKS_FOLDER,
  type ProjectExportOptions,
} from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import { numberedName, readSegment } from "@meridian/contracts/protocol";
import { exportFilename, joinPath, sourceRootOf } from "../../context/index.js";
import type { ExportDocument, ExportFolder, ExportSourceRoot } from "../ports/export-snapshot.js";
export function portableName(name: string): string {
  const nfc = name.normalize("NFC");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ZIP names must exclude filesystem control bytes.
  const safe = nfc.replace(/[\x00-\x1f<>:"/\\|?*]/g, "_").replace(/[. ]+$/, "");
  return !safe || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safe) ? `_${safe}` : safe;
}
type Entry = { name: string; kind: "file" | "folder"; children: string[] };
export function buildExportLayout(
  documents: readonly ExportDocument[],
  options: ProjectExportOptions,
  sources: readonly ExportSourceRoot[] = [],
  folders: readonly ExportFolder[] = [],
) {
  const entries = new Map<string, Entry>([["", { name: "", kind: "folder", children: [] }]]);
  function add(key: string, parent: string, name: string, kind: Entry["kind"]): string {
    if (!entries.has(key)) {
      entries.set(key, { name: portableName(name), kind, children: [] });
      entries.get(parent)?.children.push(key);
    }
    return key;
  }
  function rootFor(source: ExportSourceRoot): string | null {
    let parent: string;
    if (source.scheme === "scratch" || source.scheme === "uploads") {
      if (!options[source.scheme]) return null;
      const works = add("works", "", EXPORT_WORKS_FOLDER, "folder");
      const work = source.workId
        ? add(`work:${source.workId}`, works, source.workName ?? "Work", "folder")
        : add("no-work", works, "No Work", "folder");
      parent = add(
        `${work}:${source.scheme}`,
        work,
        source.scheme === "scratch" ? "Scratch" : "Uploads",
        "folder",
      );
      if (source.scheme === "scratch" && !source.workId)
        parent = add(
          `chat:${source.rootThreadId}`,
          parent,
          source.chatTitle || "Untitled chat",
          "folder",
        );
    } else {
      return source.scheme === "space" ? "" : null;
    }
    return parent;
  }
  const rootKeys = new Map<string, string>();
  for (const source of [...sources].sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0))) {
    const root = rootFor(source);
    if (root) rootKeys.set(joinPath(source.uri, ""), root);
  }
  function folderOf(entry: ExportFolder, segments: readonly string[]): string | null {
    let parent = rootFor(entry);
    if (parent === null) return null;
    const address = parseToolAddress(entry.uri);
    if (address) rootKeys.set(joinPath(sourceRootOf(address), ""), parent);
    let key = `${entry.scheme}:${entry.workId}:${entry.rootThreadId}`;
    for (const segment of segments) {
      key += `/${segment}`;
      parent = add(key, parent, readSegment(segment).name, "folder");
    }
    return parent;
  }
  const treeFolders = folders.flatMap((folder) => {
    const key = folderOf(folder, folder.path.split("/"));
    return key === null ? [] : [{ uri: joinPath(folder.uri, ""), key }];
  });
  for (const doc of documents) {
    const parent = folderOf(doc, doc.path.split("/").slice(0, -1));
    if (parent !== null)
      add(`doc:${doc.id}`, parent, exportFilename(doc.name, doc.extension, doc.fileType), "file");
  }
  const pathOf = new Map<string, string>([["", ""]]);
  for (const [key, { children }] of entries) {
    const parent = pathOf.get(key) as string;
    const taken = new Set(key === "" ? [EXPORT_MARKER_FILENAME] : []);
    const claim = (name: string) => {
      const clash = name.toLocaleLowerCase("en-US").normalize("NFC");
      return !taken.has(clash) && Boolean(taken.add(clash));
    };
    const own = children.map((child) => {
      const { name } = entries.get(child) as Entry;
      return claim(name) ? name : null;
    });
    children.forEach((child, index) => {
      const { name, kind } = entries.get(child) as Entry;
      let filename = own[index];
      for (let n = 2; !filename; n++)
        if (claim(numberedName(name, n, kind))) filename = numberedName(name, n, kind);
      pathOf.set(child, parent ? `${parent}/${filename}` : filename);
    });
  }
  const paths = new Map(
    documents.flatMap((doc) => {
      const path = pathOf.get(`doc:${doc.id}`);
      return path ? [[doc.id, path] as const] : [];
    }),
  );
  const roots = new Map([...rootKeys].map(([uri, key]) => [uri, pathOf.get(key) as string]));
  const folderPaths = new Map(treeFolders.map(({ uri, key }) => [uri, pathOf.get(key) as string]));
  const emptyFolders = treeFolders.flatMap(({ key }) =>
    (entries.get(key) as Entry).children.length === 0 ? [pathOf.get(key) as string] : [],
  );
  return { paths, roots, folderPaths, emptyFolders, hasWorks: entries.has("works") };
}
