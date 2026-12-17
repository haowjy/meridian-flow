import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { BASELINE_FREEZE_FILE, type Journal, padIdx, readBaselineFreeze } from "./migrations-gen";

const MIGRATIONS_REL = "packages/database/src/migrations";

function hasGitRef(repoRoot: string, ref: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], {
      cwd: repoRoot,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function readGitFile(repoRoot: string, ref: string, repoRelPath: string): Buffer | null {
  try {
    return execFileSync("git", ["show", `${ref}:${repoRelPath}`], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

/**
 * Verifies that any frozen baseline and migrations already merged on `origin/main`
 * are untouched in the working tree, and returns the count of immutable prefix entries.
 */
export function verifyOriginMainImmutability(input: {
  repoRoot: string;
  databaseDir: string;
  baseRef?: string;
}): number {
  const { repoRoot, databaseDir } = input;
  const baseRef = input.baseRef ?? "origin/main";
  const localFrozen = readBaselineFreeze(databaseDir) !== null;

  if (!hasGitRef(repoRoot, baseRef)) {
    if (!localFrozen) return 0;
    throw new Error(
      `Cannot verify merged migrations are untouched: ${baseRef} is missing. Run \`git fetch origin main\` (CI checkouts need fetch-depth: 0).`,
    );
  }

  const baseFreezeBytes = readGitFile(
    repoRoot,
    baseRef,
    `${MIGRATIONS_REL}/${BASELINE_FREEZE_FILE}`,
  );
  if (!baseFreezeBytes) {
    return localFrozen ? 1 : 0;
  }

  const migrationsDir = path.join(databaseDir, "src/migrations");
  const localFreezePath = path.join(migrationsDir, BASELINE_FREEZE_FILE);
  if (!existsSync(localFreezePath) || !readFileSync(localFreezePath).equals(baseFreezeBytes)) {
    throw new Error(
      `${MIGRATIONS_REL}/${BASELINE_FREEZE_FILE} was removed or modified after ${baseRef} froze the baseline. Baseline freeze is permanent.`,
    );
  }

  const baseJournalBytes = readGitFile(repoRoot, baseRef, `${MIGRATIONS_REL}/meta/_journal.json`);
  if (!baseJournalBytes) {
    throw new Error(`Could not read ${MIGRATIONS_REL}/meta/_journal.json from ${baseRef}.`);
  }
  const baseJournal = JSON.parse(baseJournalBytes.toString("utf8")) as Journal;
  const localJournalPath = path.join(migrationsDir, "meta/_journal.json");
  if (!existsSync(localJournalPath)) {
    throw new Error(`Missing ${localJournalPath}.`);
  }
  const localJournal = JSON.parse(readFileSync(localJournalPath, "utf8")) as Journal;

  if (localJournal.entries.length < baseJournal.entries.length) {
    throw new Error(
      `meta/_journal.json has ${localJournal.entries.length} entry/entries, fewer than ${baseRef}'s ${baseJournal.entries.length}. Merged migrations are immutable.`,
    );
  }

  for (let i = 0; i < baseJournal.entries.length; i++) {
    const baseEntry = baseJournal.entries[i];
    const localEntry = localJournal.entries[i];
    if (!isDeepStrictEqual(localEntry, baseEntry)) {
      throw new Error(
        `Migration journal entry #${i} ("${baseEntry.tag}") differs from ${baseRef}. Merged migrations are immutable; add a new forward migration instead.`,
      );
    }

    const sqlRel = `${baseEntry.tag}.sql`;
    const baseSql = readGitFile(repoRoot, baseRef, `${MIGRATIONS_REL}/${sqlRel}`);
    const localSqlPath = path.join(migrationsDir, sqlRel);
    if (!baseSql || !existsSync(localSqlPath) || !readFileSync(localSqlPath).equals(baseSql)) {
      throw new Error(
        `Migration "${sqlRel}" was modified after merging to ${baseRef}. Merged migrations are immutable; add a new forward migration instead.`,
      );
    }

    const snapRel = `meta/${padIdx(i)}_snapshot.json`;
    const baseSnap = readGitFile(repoRoot, baseRef, `${MIGRATIONS_REL}/${snapRel}`);
    const localSnapPath = path.join(migrationsDir, snapRel);
    if (!baseSnap || !existsSync(localSnapPath) || !readFileSync(localSnapPath).equals(baseSnap)) {
      throw new Error(
        `Migration snapshot "${snapRel}" was modified after merging to ${baseRef}. Merged snapshots are immutable.`,
      );
    }
  }

  return baseJournal.entries.length;
}
