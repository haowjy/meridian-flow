import path from "node:path";
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { BASELINE_FREEZE_FILE, freezeBaseline } from "./lib/migrations-gen";

const databaseDir = path.join(resolveCurrentRepoRoot(), "packages/database");
const { alreadyFrozen, removedDirs } = freezeBaseline({ databaseDir });

if (alreadyFrozen) {
  console.log(`db:freeze: baseline is already frozen (${BASELINE_FREEZE_FILE})`);
} else {
  const removed = removedDirs.length > 0 ? `; removed ${removedDirs.join(", ")}` : "";
  console.log(
    `db:freeze: froze 0000_baseline in packages/database/src/migrations/${BASELINE_FREEZE_FILE}${removed}.\n` +
      "From this commit forward, migrations merged to main are immutable; add new changes with `pnpm db:generate`.",
  );
}
