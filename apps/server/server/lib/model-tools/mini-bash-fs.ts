import type { BashResult } from "@meridian/contracts/threads";
import {
  Bash,
  type CpOptions,
  defineCommand,
  type FileContent,
  type FsStat,
  type IFileSystem,
  InMemoryFs,
  type MkdirOptions,
  type RmOptions,
} from "just-bash/browser";

export const WORKSPACE = "/workspace";
export const HOME = "/home";

export type FlowEntry =
  | { kind: "directory" }
  | { kind: "file"; documentId: string | null; text: boolean; size?: number; mtime?: Date };

export type FlowWriteDenial = "EACCES" | "EROFS";

/** The Flow tree as mini-bash sees it, addressed by Flow tool paths (`kb/x`, `~/spaces/a/y`). */
export interface FlowTree {
  stat(address: string): Promise<FlowEntry | null>;
  list(address: string): Promise<ReadonlyMap<string, FlowEntry> | null>;
  /** Plain text of a text document; records the base the call's writes plan against. */
  read(address: string): Promise<string>;
  /** Whether this call may create, change or remove what is at `address`. */
  denial(address: string, entry: FlowEntry | null): Promise<FlowWriteDenial | null>;
  /** Whether a move between the two addresses stays in one file list (else Flow copies). */
  sameList(from: string, to: string): boolean;
}

/** Structural changes in the order the command made them. */
export type FlowStep =
  | { op: "mkdir"; path: string }
  | { op: "mv"; from: string; to: string }
  | { op: "rm"; path: string };

/**
 * Flow applies a plan as steps, then writes, then deletes, so a delete never runs before the
 * copy it was paired with has saved (`cp a b && rm a`).
 */
export type FlowPlan = {
  /** Folders, moves, and the removals a later step or write needs out of the way, in order. */
  steps: FlowStep[];
  /** Final text of every document this call wrote, at its final path, in path order. */
  writes: { path: string; text: string; documentId: string | null }[];
  /** Removals nothing later in the call touches. */
  deletes: string[];
};

/** A document's text as this call sees it, shared by every path that reaches the document. */
type Staged = { text: string | null; dirty: boolean };

type FileNode = {
  kind: "file";
  /** Where the text is read from until this call writes it. */
  base: string | null;
  documentId: string | null;
  staged: Staged;
  /** Exists in Flow when the structural replay reaches it. */
  real: boolean;
};

type DirNode = {
  kind: "dir";
  base: string | null;
  real: boolean;
  /** Moved between lists: what `base` holds reaches this folder as copies, not those documents. */
  copied: boolean;
};

type Node = FileNode | DirNode | { kind: "gone" };

type Found = (FileNode & { size?: number; mtime?: Date }) | DirNode | null;

const ERRORS = {
  ENOENT: "no such file or directory",
  EEXIST: "file already exists",
  EISDIR: "illegal operation on a directory",
  ENOTDIR: "not a directory",
  ENOTEMPTY: "directory not empty",
  EACCES: "permission denied",
  EROFS: "read-only file system",
  EPERM: "operation not permitted",
  EINVAL: "invalid argument",
} as const;

function fail(code: keyof typeof ERRORS, op: string, path: string): Error {
  return Object.assign(new Error(`${code}: ${ERRORS[code]}, ${op} '${path}'`), { code });
}

/**
 * just-bash awaits only settled promises, so a command never gives up the thread by itself.
 * Every file operation yields a macrotask so other chats and requests run between them.
 * `setTimeout` is the fallback where `setImmediate` is missing (a Worker); Node clamps it to 1 ms.
 */
const schedule: (run: () => void) => unknown =
  typeof setImmediate === "function" ? setImmediate : (run) => setTimeout(run, 0);
const turn = () => new Promise<void>((resolve) => schedule(resolve));

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const textOf = (content: FileContent) =>
  typeof content === "string" ? content : decoder.decode(content);

function parentOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at <= 0 ? "/" : path.slice(0, at);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** A node as Flow's copy between lists leaves it: a new document holding the same text. */
function copyOf(node: Node): Node {
  if (node.kind === "dir") return { ...node, copied: true };
  if (node.kind === "file") return { ...node, documentId: null, staged: { ...node.staged } };
  return node;
}

/** The Flow address of a mini-bash path, or null for paths outside Flow (`/tmp`, `/usr`). */
export function flowAddress(path: string): string | null {
  if (under(path, WORKSPACE)) return path.slice(WORKSPACE.length + 1);
  if (under(path, HOME)) return `~/${path.slice(HOME.length + 1)}`;
  return null;
}

function joinAddress(base: string, rest: string): string {
  if (!rest) return base;
  return base === "" || base.endsWith("/") ? `${base}${rest}` : `${base}/${rest}`;
}

/**
 * One filesystem over every Flow mount, so `mv` between mounts reaches Flow as one move (keeping
 * document identity, or Flow's copy between lists) instead of a write and a delete. Reads load
 * lazily; every change stays in this overlay until the call ends and {@link plan} hands it to
 * Flow. `/tmp` and the system folders live in memory and vanish with the call.
 */
export class FlowDocumentFs implements IFileSystem {
  readonly #tree: FlowTree;
  readonly #local = new InMemoryFs();
  readonly #overlay = new Map<string, Node>();
  readonly #steps: FlowStep[] = [];
  readonly #staged = new Map<string, Staged>();
  readonly #texts = new Map<string, Promise<string>>();

  constructor(tree: FlowTree) {
    this.#tree = tree;
    this.#local.mkdirSync("/tmp", { recursive: true });
  }

  plan(): FlowPlan {
    const written = new Set<Staged>();
    const writes = [...this.#overlay]
      .flatMap(([path, node]) =>
        node.kind === "file" && node.staged.dirty
          ? [{ path: flowAddress(path) as string, node }]
          : [],
      )
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .flatMap(({ path, node }) => {
        if (written.has(node.staged)) return [];
        written.add(node.staged);
        return [{ path, text: node.staged.text ?? "", documentId: node.documentId }];
      });
    const related = (a: string, b: string) => under(a, b) || under(b, a);
    const touches = (step: FlowStep, path: string) =>
      step.op === "mv"
        ? related(step.from, path) || related(step.to, path)
        : related(step.path.replace(/\/$/, ""), path);
    const steps: FlowStep[] = [];
    const deletes: string[] = [];
    for (const [index, step] of this.#steps.entries()) {
      if (step.op !== "rm") steps.push(step);
      else if (
        this.#steps.slice(index + 1).some((later) => touches(later, step.path)) ||
        writes.some((write) => related(write.path, step.path))
      )
        steps.push(step);
      else deletes.push(step.path);
    }
    return { steps, writes, deletes };
  }

  #stagedFor(documentId: string | null): Staged {
    if (documentId === null) return { text: null, dirty: false };
    let staged = this.#staged.get(documentId);
    if (!staged) {
      staged = { text: null, dirty: false };
      this.#staged.set(documentId, staged);
    }
    return staged;
  }

  async #find(path: string): Promise<Found> {
    if (path === WORKSPACE || path === HOME)
      return { kind: "dir", base: flowAddress(`${path}/`) ?? "", real: true, copied: false };
    const own = this.#overlay.get(path);
    if (own) return own.kind === "gone" ? null : own;
    let base = flowAddress(path) as string;
    let copied = false;
    for (
      let at = parentOf(path);
      at !== WORKSPACE && at !== HOME && at !== "/";
      at = parentOf(at)
    ) {
      const node = this.#overlay.get(at);
      if (!node) continue;
      if (node.kind !== "dir" || node.base === null) return null;
      base = joinAddress(node.base, path.slice(at.length + 1));
      copied = node.copied;
      break;
    }
    const entry = await this.#tree.stat(base);
    if (!entry) return null;
    if (entry.kind === "directory") return { kind: "dir", base, real: true, copied };
    const documentId = copied ? null : entry.documentId;
    return {
      kind: "file",
      base,
      documentId,
      staged: this.#stagedFor(documentId),
      real: true,
      ...(entry.size === undefined ? {} : { size: entry.size }),
      ...(entry.mtime ? { mtime: entry.mtime } : {}),
    };
  }

  async #text(found: FileNode, path: string): Promise<string> {
    if (found.staged.text !== null) return found.staged.text;
    if (found.base === null) return "";
    const key = found.documentId ?? found.base;
    let text = this.#texts.get(key);
    if (!text) {
      text = this.#tree.read(found.base);
      this.#texts.set(key, text);
    }
    try {
      return await text;
    } catch (cause) {
      this.#texts.delete(key);
      if (cause instanceof Error && "code" in cause) throw cause;
      throw fail("EACCES", "open", path);
    }
  }

  async #deny(path: string, entry: FlowEntry | null, op: string): Promise<void> {
    const denial = await this.#tree.denial(flowAddress(path) as string, entry);
    if (denial) throw fail(denial, op, path);
  }

  async #parentDir(path: string, op: string): Promise<DirNode> {
    const parent = await this.#find(parentOf(path));
    if (!parent) throw fail("ENOENT", op, path);
    if (parent.kind !== "dir") throw fail("ENOTDIR", op, path);
    return parent;
  }

  async #setText(path: string, text: string, op: string): Promise<void> {
    if (flowAddress(path) === null) return this.#local.writeFile(path, text);
    const found = await this.#find(path);
    if (found?.kind === "dir") throw fail("EISDIR", op, path);
    if (!found) {
      await this.#parentDir(path, op);
      await this.#deny(path, null, op);
      this.#overlay.set(path, {
        kind: "file",
        base: null,
        documentId: null,
        staged: { text, dirty: true },
        real: false,
      });
      return;
    }
    if (!found.staged.dirty)
      await this.#deny(path, { kind: "file", documentId: found.documentId, text: true }, op);
    found.staged.text = text;
    found.staged.dirty = true;
    this.#overlay.set(path, {
      kind: "file",
      base: found.base,
      documentId: found.documentId,
      staged: found.staged,
      real: found.real,
    });
  }

  async readFile(path: string, _options?: unknown): Promise<string> {
    await turn();
    if (flowAddress(path) === null) return this.#local.readFile(path);
    const found = await this.#find(path);
    if (!found) throw fail("ENOENT", "open", path);
    if (found.kind === "dir") throw fail("EISDIR", "read", path);
    return this.#text(found, path);
  }

  async readFileBuffer(path: string): Promise<Uint8Array> {
    await turn();
    if (flowAddress(path) === null) return this.#local.readFileBuffer(path);
    return encoder.encode(await this.readFile(path));
  }

  async writeFile(path: string, content: FileContent, _options?: unknown): Promise<void> {
    await turn();
    await this.#setText(path, textOf(content), "open");
  }

  async appendFile(path: string, content: FileContent, _options?: unknown): Promise<void> {
    await turn();
    if (flowAddress(path) === null) return this.#local.appendFile(path, content);
    const found = await this.#find(path);
    const before = found?.kind === "file" ? await this.#text(found, path) : "";
    await this.#setText(path, before + textOf(content), "open");
  }

  async exists(path: string): Promise<boolean> {
    await turn();
    if (path === "/") return true;
    if (flowAddress(path) === null) return this.#local.exists(path);
    return (await this.#find(path)) !== null;
  }

  async stat(path: string): Promise<FsStat> {
    await turn();
    if (path === "/" || flowAddress(path) === null) return this.#local.stat(path);
    const found = await this.#find(path);
    if (!found) throw fail("ENOENT", "stat", path);
    if (found.kind === "dir")
      return {
        isFile: false,
        isDirectory: true,
        isSymbolicLink: false,
        mode: 0o755,
        size: 0,
        mtime: new Date(),
      };
    // Never loads text: `ls -l` or `find` over a folder would read every document in it.
    const text = found.staged.text;
    const size = text !== null ? encoder.encode(text).length : (found.size ?? 0);
    return {
      isFile: true,
      isDirectory: false,
      isSymbolicLink: false,
      mode: 0o644,
      size,
      mtime: found.mtime ?? new Date(),
    };
  }

  lstat(path: string): Promise<FsStat> {
    return this.stat(path);
  }

  async readdir(path: string): Promise<string[]> {
    return (await this.readdirWithFileTypes(path)).map((entry) => entry.name);
  }

  async readdirWithFileTypes(
    path: string,
  ): Promise<{ name: string; isFile: boolean; isDirectory: boolean; isSymbolicLink: boolean }[]> {
    await turn();
    const entry = (name: string, isDirectory: boolean) => ({
      name,
      isFile: !isDirectory,
      isDirectory,
      isSymbolicLink: false,
    });
    if (path === "/") {
      const local = (await this.#local.readdirWithFileTypes("/")).map((item) =>
        entry(item.name, item.isDirectory),
      );
      return [...local, entry("home", true), entry("workspace", true)].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
    }
    if (flowAddress(path) === null) return this.#local.readdirWithFileTypes(path);
    const found = await this.#find(path);
    if (!found) throw fail("ENOENT", "scandir", path);
    if (found.kind !== "dir") throw fail("ENOTDIR", "scandir", path);
    const names = new Map<string, boolean>();
    const listed = found.base === null ? null : await this.#tree.list(found.base);
    for (const [name, child] of listed ?? []) names.set(name, child.kind === "directory");
    for (const [key, node] of this.#overlay) {
      if (parentOf(key) !== path) continue;
      if (node.kind === "gone") names.delete(baseName(key));
      else names.set(baseName(key), node.kind === "dir");
    }
    return [...names]
      .map(([name, isDirectory]) => entry(name, isDirectory))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async mkdir(path: string, options?: MkdirOptions): Promise<void> {
    await turn();
    if (flowAddress(path) === null) return this.#local.mkdir(path, options);
    const found = await this.#find(path);
    if (found) {
      if (found.kind === "dir" && options?.recursive) return;
      throw fail("EEXIST", "mkdir", path);
    }
    if (options?.recursive && !(await this.#find(parentOf(path))))
      await this.mkdir(parentOf(path), options);
    await this.#parentDir(path, "mkdir");
    await this.#deny(path, null, "mkdir");
    this.#overlay.set(path, { kind: "dir", base: null, real: true, copied: false });
    this.#steps.push({ op: "mkdir", path: `${flowAddress(path)}/` });
  }

  async rm(path: string, options?: RmOptions): Promise<void> {
    await turn();
    if (flowAddress(path) === null) return this.#local.rm(path, options);
    if (path === WORKSPACE || path === HOME) throw fail("EPERM", "rm", path);
    const found = await this.#find(path);
    if (!found) {
      if (options?.force) return;
      throw fail("ENOENT", "rm", path);
    }
    if (found.kind === "dir" && !options?.recursive && (await this.readdir(path)).length > 0)
      throw fail("ENOTEMPTY", "rm", path);
    const real = found.real;
    if (real)
      await this.#deny(
        path,
        found.kind === "dir"
          ? { kind: "directory" }
          : { kind: "file", documentId: found.documentId, text: true },
        "rm",
      );
    this.#dropUnder(path);
    this.#overlay.set(path, { kind: "gone" });
    if (real) this.#steps.push({ op: "rm", path: flowAddress(path) as string });
  }

  #dropUnder(path: string): Map<string, Node> {
    const moved = new Map<string, Node>();
    for (const [key, node] of this.#overlay)
      if (key !== path && under(key, path)) {
        moved.set(key.slice(path.length), node);
        this.#overlay.delete(key);
      }
    return moved;
  }

  /** What this call staged under `path`, as the copies Flow makes moving it between lists. */
  #copiesUnder(path: string): Map<string, Node> {
    const copies = new Map<string, Node>();
    for (const [key, node] of this.#overlay)
      if (key !== path && under(key, path)) copies.set(key.slice(path.length), copyOf(node));
    return copies;
  }

  async mv(src: string, dest: string): Promise<void> {
    await turn();
    const local = (path: string) => flowAddress(path) === null;
    if (local(src) && local(dest)) return this.#local.mv(src, dest);
    if (local(src) || local(dest)) {
      await this.cp(src, dest, { recursive: true });
      return this.rm(src, { recursive: true });
    }
    const found = await this.#find(src);
    if (!found) throw fail("ENOENT", "rename", src);
    const target = await this.#find(dest);
    if (target?.kind === "dir") dest = `${dest}/${baseName(src)}`;
    if (dest === src) return;
    if (under(dest, src)) throw fail("EINVAL", "rename", dest);
    const replaced = await this.#find(dest);
    if (replaced?.kind === "dir") throw fail("EISDIR", "rename", dest);
    await this.#parentDir(dest, "rename");
    const from = flowAddress(src) as string;
    const to = flowAddress(dest) as string;
    const copies = !this.#tree.sameList(from, to);
    const real = found.real;
    const entry: FlowEntry =
      found.kind === "dir"
        ? { kind: "directory" }
        : { kind: "file", documentId: found.documentId, text: true };
    if (real && !copies) await this.#deny(src, entry, "rename");
    await this.#deny(dest, null, "rename");
    if (replaced) await this.rm(dest, { force: true });

    const children = copies ? this.#copiesUnder(src) : this.#dropUnder(src);
    const node: Node =
      found.kind === "dir"
        ? { kind: "dir", base: found.base, real, copied: found.copied }
        : {
            kind: "file",
            base: found.base,
            documentId: found.documentId,
            staged: found.staged,
            real,
          };
    if (!copies) this.#overlay.set(src, { kind: "gone" });
    this.#overlay.set(dest, copies ? copyOf(node) : node);
    for (const [rest, child] of children) this.#overlay.set(dest + rest, child);
    if (real) this.#steps.push({ op: "mv", from, to });
  }

  async cp(src: string, dest: string, options?: CpOptions): Promise<void> {
    await turn();
    if (flowAddress(src) === null && flowAddress(dest) === null)
      return this.#local.cp(src, dest, options);
    const stat = await this.stat(src).catch(() => null);
    if (!stat) throw fail("ENOENT", "cp", src);
    if (stat.isDirectory) {
      if (!options?.recursive) throw fail("EISDIR", "cp", src);
      if (!(await this.exists(dest))) await this.mkdir(dest);
      for (const name of await this.readdir(src))
        await this.cp(`${src}/${name}`, `${dest}/${name}`, options);
      return;
    }
    const text = await this.readFile(src);
    const into = (await this.exists(dest)) && (await this.stat(dest)).isDirectory;
    await this.#setText(into ? `${dest}/${baseName(src)}` : dest, text, "copyfile");
  }

  resolvePath(base: string, path: string): string {
    return this.#local.resolvePath(base, path);
  }

  getAllPaths(): string[] {
    return [];
  }

  async chmod(path: string, _mode: number): Promise<void> {
    if (!(await this.exists(path))) throw fail("ENOENT", "chmod", path);
  }

  async utimes(path: string, _atime: Date, _mtime: Date): Promise<void> {
    if (!(await this.exists(path))) throw fail("ENOENT", "utime", path);
  }

  async symlink(_target: string, linkPath: string): Promise<void> {
    throw fail("EPERM", "symlink", linkPath);
  }

  async link(_existingPath: string, newPath: string): Promise<void> {
    throw fail("EPERM", "link", newPath);
  }

  async readlink(path: string): Promise<string> {
    throw fail("EINVAL", "readlink", path);
  }

  async realpath(path: string): Promise<string> {
    if (!(await this.exists(path))) throw fail("ENOENT", "realpath", path);
    return path;
  }
}

const OUTPUT_CAP = 32 * 1024;
/** Programs just-bash leaves out or a writer's project can't run, answered in Flow's words. */
const MISSING = [
  "python",
  "python3",
  "pip",
  "pip3",
  "node",
  "npm",
  "npx",
  "pnpm",
  "git",
  "curl",
  "wget",
  "tar",
  "yq",
  "xan",
  "sqlite3",
].map((name) =>
  defineCommand(name, async () => ({
    stdout: "",
    stderr: `bash: ${name}: not available here. Mini-bash has no Python, Node, git or network; use the commands it has.\n`,
    exitCode: 127,
  })),
);

function capped(text: string): string {
  if (text.length <= OUTPUT_CAP) return text;
  const head = text.slice(0, OUTPUT_CAP / 2);
  const tail = text.slice(-OUTPUT_CAP / 2);
  const cut = new TextEncoder().encode(text.slice(head.length, text.length - tail.length)).length;
  return `${head}\n[... truncated ${cut} bytes; narrow the command or pipe through head/tail ...]\n${tail}`;
}

function hintFor(stderr: string): string | undefined {
  if (/\/tmp\/\S*: No such file or directory/.test(stderr))
    return "/tmp is cleared between bash calls.";
  if (/limit exceeded|increase executionLimits\.|exceeded execution deadline/.test(stderr))
    return "Mini-bash caps loops, commands and run time; do less per call.";
  return undefined;
}

/** Runs one command over `fs`, shaped for the model: capped output and a hint on known dead ends. */
export async function runMiniBash(
  fs: FlowDocumentFs,
  command: string,
  options: { signal: AbortSignal; timeoutMs: number },
): Promise<Omit<BashResult, "files">> {
  const run = await new Bash({
    fs,
    cwd: WORKSPACE,
    env: { HOME, PWD: WORKSPACE, USER: "writer" },
    customCommands: MISSING,
    executionLimitProfile: "hardened",
    executionLimits: { maxExecutionTimeMs: options.timeoutMs },
  }).exec(command, { signal: options.signal });
  const hint = hintFor(run.stderr);
  return {
    exitCode: run.exitCode,
    stdout: capped(run.stdout),
    stderr: capped(run.stderr),
    ...(hint ? { hint } : {}),
  };
}
