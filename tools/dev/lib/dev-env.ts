import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { isMainCheckout, listCheckoutPaths, runGit } from "./checkout.ts";

export const LOCAL_DEV_POSTGRES_PORT = 54423;
export const LOCAL_TEST_POSTGRES_PORT = 54424;
// The Postgres 16 container's port. Main `.env` files written before the move still name it;
// `applyDevEnvToProcess` points them at the current server. Delete with the old container's last user.
export const RETIRED_DEV_POSTGRES_PORT = 54422;

export function validateDbName(name: string): void {
  if (!/^[a-z_][a-z0-9_-]*$/.test(name)) {
    throw new Error(`Refusing to use unsafe database name: ${name || "<empty>"}`);
  }
  if (Buffer.byteLength(name, "utf8") > 63) {
    throw new Error(`Refusing to use database name longer than 63 bytes: ${name}`);
  }
}

export function isLocalHostname(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

const MAX_SLUG_LENGTH = 48;

export interface DevDatabase {
  readonly envVar: string;
  readonly label: string;
  readonly migrationsDir: string;
}

export const DEV_DATABASES: readonly DevDatabase[] = [
  {
    envVar: "DATABASE_URL",
    label: "Meridian local Postgres",
    migrationsDir: "packages/database/src/migrations",
  },
];

export function resolveCurrentRepoRoot(cwd = process.cwd(), timeout?: number): string {
  const repoRoot = runGit(cwd, ["rev-parse", "--show-toplevel"], timeout);
  if (!repoRoot) throw new Error(`git did not report a repository root for ${cwd}`);
  return repoRoot;
}

export function resolveMainCheckoutRoot(repoRoot: string): string {
  const commonDir = runGit(repoRoot, ["rev-parse", "--git-common-dir"]);
  return path.dirname(path.isAbsolute(commonDir) ? commonDir : path.resolve(repoRoot, commonDir));
}

// Compare directories by device and inode, never by path text; on a disk that ignores letter case git and Node can spell one directory two ways
function isSameDirectory(a: string, b: string): boolean {
  const [first, second] = [statSync(a), statSync(b)];
  return first.dev === second.dev && first.ino === second.ino;
}

function readEnvFile(envPath: string): Record<string, string> {
  if (!existsSync(envPath)) return {};
  return Object.fromEntries(
    Object.entries(parseEnv(readFileSync(envPath, "utf8"))).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

function readMainEnvFile(repoRoot: string): Record<string, string> {
  return readEnvFile(path.join(resolveMainCheckoutRoot(repoRoot), ".env"));
}

function databaseNameFromUrl(databaseUrl: string): string {
  const name = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ""));
  if (!name) throw new Error("DATABASE_URL has no database name");
  return name;
}

export function resolveWorktreeDatabaseName(baseDbName: string, slug: string): string {
  if (
    slug.startsWith("test-run-") ||
    slug.startsWith("test-manual-") ||
    slug.startsWith("test-tpl-")
  ) {
    throw new Error(`Worktree database slug uses a reserved test namespace: ${slug}`);
  }
  const name = `${baseDbName}_${slug}`;
  validateDbName(name);
  return name;
}

export function toLocalTestPostgresUrl(databaseUrl: string): string {
  const rewritten = new URL(databaseUrl);
  if (isLocalHostname(rewritten.hostname)) {
    rewritten.port = String(LOCAL_TEST_POSTGRES_PORT);
  }
  return rewritten.toString();
}

function rewriteDatabaseName(url: string, dbName: string): string {
  const rewritten = new URL(url);
  rewritten.pathname = `/${dbName}`;
  if (isLocalHostname(rewritten.hostname) && rewritten.port === String(RETIRED_DEV_POSTGRES_PORT)) {
    rewritten.port = String(LOCAL_DEV_POSTGRES_PORT);
  }
  return rewritten.toString();
}

function databaseSlug(checkoutRealpath: string): string {
  const name =
    path
      .basename(checkoutRealpath)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "worktree";
  if (name.length <= MAX_SLUG_LENGTH) return name;
  const suffix = createHash("sha256").update(name).digest("hex").slice(0, 6);
  return `${name.slice(0, MAX_SLUG_LENGTH - suffix.length - 1)}-${suffix}`;
}

function liveLinkedWorktrees(repoRoot: string): string[] {
  // Git still lists a worktree whose directory is gone.
  return listCheckoutPaths(repoRoot)
    .filter((worktree) => existsSync(path.join(worktree, ".git")) && !isMainCheckout(worktree))
    .map((worktree) => realpathSync(worktree));
}

function resolveOwnDatabaseSlug(repoRoot: string): string {
  const checkout = realpathSync(repoRoot);
  const slug = databaseSlug(checkout);
  const twin = liveLinkedWorktrees(repoRoot).find(
    (other) => !isSameDirectory(other, checkout) && databaseSlug(other) === slug,
  );
  if (twin) {
    throw new Error(
      `${checkout} and ${twin} have the same directory name, so both would use the database named for "${slug}". Move one of them to a directory with another name.`,
    );
  }
  return slug;
}

export function resolveLiveWorktreeDatabaseNames(
  repoRoot: string,
  baseDbNames: readonly string[],
): Set<string> {
  const live = new Set<string>();
  for (const worktree of liveLinkedWorktrees(repoRoot)) {
    for (const baseDbName of baseDbNames) {
      live.add(resolveWorktreeDatabaseName(baseDbName, databaseSlug(worktree)));
    }
  }
  return live;
}

export function fillDevEnv(repoRoot: string, env: NodeJS.ProcessEnv): void {
  const local = readEnvFile(path.join(repoRoot, ".env.local"));
  for (const db of DEV_DATABASES) {
    if (local[db.envVar]) {
      throw new Error(
        `${db.envVar} is set in ${path.join(repoRoot, ".env.local")}. Set it in the main checkout's .env: ` +
          `the base database has one source, and linked worktrees derive theirs from it.`,
      );
    }
  }
  const main = readMainEnvFile(repoRoot);
  for (const [key, value] of Object.entries(local)) {
    if (env[key] === undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(main)) {
    if (env[key] === undefined && !(key in local)) env[key] = value;
  }

  env.LOG_DIR = resolveDevLogDir(repoRoot, env.LOG_DIR);
}

export function applyDevEnvToProcess(
  repoRoot = resolveCurrentRepoRoot(),
  env: NodeJS.ProcessEnv = process.env,
): void {
  fillDevEnv(repoRoot, env);

  const mainEnv = readMainEnvFile(repoRoot);
  for (const db of DEV_DATABASES) {
    const fileUrl = mainEnv[db.envVar];
    if (!fileUrl) continue;
    const baseDbName = databaseNameFromUrl(fileUrl);
    const expected = isMainCheckout(repoRoot)
      ? baseDbName
      : resolveWorktreeDatabaseName(baseDbName, resolveOwnDatabaseSlug(repoRoot));
    const actual = databaseNameFromUrl(env[db.envVar] || fileUrl);
    if (actual !== baseDbName && actual !== expected) {
      throw new Error(
        `${db.envVar} names database "${actual}" but this checkout's is "${expected}". ` +
          `It is left over from another checkout: unset ${db.envVar} in this shell` +
          `, and run \`pnpm dev --restart\` if a dev stack is running.`,
      );
    }
    env[db.envVar] = rewriteDatabaseName(fileUrl, expected);
  }
}

export function resolveDevLogDir(repoRoot: string, override?: string): string {
  const raw = override?.trim();
  if (raw && path.isAbsolute(raw)) return raw;
  return path.join(repoRoot, "logs", "events");
}

export function resolveMainDatabaseNames(repoRoot: string): string[] {
  const env = readMainEnvFile(repoRoot);
  return DEV_DATABASES.flatMap((db) => {
    const value = env[db.envVar];
    if (!value) return [];
    try {
      return [databaseNameFromUrl(value)];
    } catch {
      return [];
    }
  });
}
