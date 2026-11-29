import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { assertThrowawayDatabaseForRunDbTests } from "@meridian/database/__test-support__/db-fixtures";
import { defineProject } from "vitest/config";

import { databaseWorkers } from "../../tools/ci/vitest-shared";

const DATABASE_URL = process.env.DATABASE_URL;
if (process.env.RUN_DB_TESTS !== "1" || !DATABASE_URL) {
  throw new Error("DB tests require RUN_DB_TESTS=1 and a dedicated throwaway DATABASE_URL.");
}
assertThrowawayDatabaseForRunDbTests(DATABASE_URL);

const root = fileURLToPath(new URL("../..", import.meta.url));
const workerDatabaseUrls = process.env.DB_TEST_DATABASE_URLS
  ? (JSON.parse(process.env.DB_TEST_DATABASE_URLS) as string[])
  : [];
const expectedSuites = [
  "apps/server/server/domains/import/import-resume.db.test.ts",
  "apps/server/server/domains/import/import-upload.db.test.ts",
  "apps/server/server/domains/collab/seed-batch.db.test.ts",
  "apps/server/server/domains/collab/rooms/postgres-document-rooms.db.test.ts",
  "apps/server/server/lib/thread-deletion-proof.db.test.ts",
  "apps/server/server/domains/preferences/adapters/drizzle/account-settings-repository.db.test.ts",
  "apps/server/server/domains/mcp/adapters/drizzle/connection-store.db.test.ts",
  "apps/server/server/domains/packages/__tests__/agent-revision-store.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/chat-feed.adapter-contract.db.test.ts",
  "apps/server/server/domains/billing/adapters/__conformance__/drizzle-credit-ledger.db.test.ts",
  "apps/server/server/domains/collab/adapters/drizzle-document-derivations.db.test.ts",
  "apps/server/server/domains/collab/adapters/drizzle-drafts.db.test.ts",
  "apps/server/server/domains/collab/link-binding.db.test.ts",
  "apps/server/server/domains/collab/collab-domain.reverse-turn.db.test.ts",
  "apps/server/server/domains/collab/turn-inverse.db.test.ts",
  "apps/server/server/domains/collab/inverse-attribution.db.test.ts",
  "apps/server/server/domains/collab/model-inverse.db.test.ts",
  "apps/server/server/domains/collab/collab-domain.image-paths.db.test.ts",
  "apps/server/server/domains/collab/grep-text.db.test.ts",
  "apps/server/server/domains/collab/document-revisions.db.test.ts",
  "apps/server/server/domains/context/adapters/document-link-scope.db.test.ts",
  "apps/server/server/domains/context/adapters/tree-list-store.db.test.ts",
  "apps/server/server/domains/context/tree/retention.db.test.ts",
  "apps/server/server/domains/context/adapters/context-fs/drizzle-store.db.test.ts",
  "apps/server/server/domains/context/adapters/drizzle-link-ahead-registry.db.test.ts",
  "apps/server/server/domains/context/document-link-resolution.db.test.ts",
  "apps/server/server/domains/context/adapters/lineage-scratch-arrivals.db.test.ts",
  "apps/server/server/domains/context/adapters/project-context-availability.db.test.ts",
  "apps/server/server/domains/context/link-ahead-arrivals.db.test.ts",
  "apps/server/server/domains/context/uploads/upload-intake.db.test.ts",
  "apps/server/server/domains/context/figures/figure-assets.db.test.ts",
  "apps/server/server/domains/context/promotion/adapters/drizzle-result-repository.db.test.ts",
  "apps/server/server/domains/file-policy/adapters/drizzle-file-facts.db.test.ts",
  "apps/server/server/domains/file-policy/file-access.db.test.ts",
  "apps/server/server/domains/notices/adapters/drizzle-notice-port.db.test.ts",
  "apps/server/server/domains/projects/project-bootstrap.db.test.ts",
  "apps/server/server/domains/projects/project-bootstrap-readiness.db.test.ts",
  "apps/server/server/domains/projects/provisioning-race.db.test.ts",
  "apps/server/server/domains/projects/slug-routing.db.test.ts",
  "apps/server/server/domains/projects/work-repository.db.test.ts",
  "apps/server/server/domains/recent-documents/adapters/drizzle/recent-documents-repository.db.test.ts",
  "apps/server/server/domains/runtime/loop/execution-finalizer.db.test.ts",
  "apps/server/server/domains/runtime/loop/compaction-protocol.db.test.ts",
  "apps/server/server/domains/runtime/shown-links.db.test.ts",
  "apps/server/server/domains/runtime/handoff/brief-service.db.test.ts",
  "apps/server/server/domains/runtime/handoff/brief-request.db.test.ts",
  "apps/server/server/domains/runtime/handoff/brief-rollback.db.test.ts",
  "apps/server/server/domains/runtime/asks/permission-answer.db.test.ts",
  "apps/server/server/domains/runtime/loop/control-protocol.db.test.ts",
  "apps/server/server/domains/runtime/loop/stop-protocol.db.test.ts",
  "apps/server/server/domains/runtime/loop/work-context-notices.db.test.ts",
  "apps/server/server/domains/runtime/loop/available-skills.db.test.ts",
  "apps/server/server/domains/runtime/loop/run-session.db.test.ts",
  "apps/server/server/domains/runtime/loop/turn-context-assembly.db.test.ts",
  "apps/server/server/domains/runtime/loop/wake-scheduling.db.test.ts",
  "apps/server/server/domains/runtime/loop/__tests__/credits.db.test.ts",
  "apps/server/server/domains/runtime/loop/__tests__/frozen-prompt.db.test.ts",
  "apps/server/server/domains/runtime/loop/__tests__/inbox-drain.db.test.ts",
  "apps/server/server/domains/runtime/loop/__tests__/read-tool-recovery.db.test.ts",
  "apps/server/server/domains/runtime/spawn/report-publication.db.test.ts",
  "apps/server/server/domains/runtime/spawn/child-run-coordinator.db.test.ts",
  "apps/server/server/domains/runtime/spawn/spawn-transcript.db.test.ts",
  "apps/server/server/domains/runtime/spawn/thread-history.db.test.ts",
  "apps/server/server/domains/runtime/spawn/thread-ls.db.test.ts",
  "apps/server/server/domains/runtime/asks/ask-claims.db.test.ts",
  "apps/server/server/domains/runtime/asks/ask-service.db.test.ts",
  "apps/server/server/domains/runtime/adapters/drizzle-loop-ports.db.test.ts",
  "apps/server/server/domains/runtime/adapters/drizzle-run-state.db.test.ts",
  "apps/server/server/domains/runtime/admission/user-turn-admission.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/thread-repository-root.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/thread-liveness.db.test.ts",
  "apps/server/server/domains/threads/thread-event-hub.db.test.ts",
  "apps/server/server/domains/threads/thread-snapshot.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/thread-activity.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/thread-work-membership-races.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/execution-report-repository.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/model-response-cache-prediction.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/turn-position.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/transcript-reader.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/transcript-reader-transaction.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/thread-ls-requester-plan.db.test.ts",
  "apps/server/server/domains/threads/domain/rebind-thread-work.db.test.ts",
  "apps/server/server/domains/threads/domain/thread-trash-lifecycle.db.test.ts",
  "apps/server/server/domains/threads/domain/transcript-page.db.test.ts",
  "apps/server/server/domains/threads/domain/derive-conversation.db.test.ts",
  "apps/server/server/domains/threads/domain/prompt-bakes.db.test.ts",
  "apps/server/server/domains/threads/domain/block-update.db.test.ts",
  "apps/server/server/lib/thread-work-rebind-route.db.test.ts",
  "apps/server/server/domains/threads/adapters/drizzle/turn-start-race.db.test.ts",
  "apps/server/server/lib/compose.write-tool.db.test.ts",
  "apps/server/server/lib/compose.tree-tools.db.test.ts",
  "apps/server/server/lib/compose.model-returned.db.test.ts",
  "apps/server/server/lib/compose.file-access-tools.db.test.ts",
  "apps/server/server/lib/compose.runtime-settlement.db.test.ts",
  "apps/server/server/lib/model-tools/skills.db.test.ts",
  "apps/server/server/lib/model-tools/shown-link-capture.db.test.ts",
  "apps/server/server/lib/document-properties-route.db.test.ts",
  "apps/server/server/lib/observability-shutdown.db.test.ts",
  "apps/server/server/lib/thread-creation.db.test.ts",
  "apps/server/server/lib/thread-transcript-route.db.test.ts",
  "apps/server/server/lib/routes/context-thread-existing-document.db.test.ts",
  "apps/server/server/shared/drizzle-transaction.db.test.ts",
  "apps/server/server/test-support/drizzle-reset.db.test.ts",
  "packages/database/src/consume-credit-lots-fifo.db.test.ts",
  "tools/dev/lib/migration-runner.db.test.ts",
] as const;
const discoveredSuites = globSync("{apps/server,packages/database,tools/dev}/**/*.db.test.ts", {
  cwd: root,
}).sort();
const missingSuites = expectedSuites.filter((suite) => !discoveredSuites.includes(suite));
const unexpectedSuites = discoveredSuites.filter(
  (suite) => !expectedSuites.includes(suite as (typeof expectedSuites)[number]),
);
if (missingSuites.length > 0 || unexpectedSuites.length > 0) {
  throw new Error(
    [
      missingSuites.length > 0 ? `missing: ${missingSuites.join(", ")}` : undefined,
      unexpectedSuites.length > 0 ? `unregistered: ${unexpectedSuites.join(", ")}` : undefined,
    ]
      .filter(Boolean)
      .join("; ")
      .replace(/^/, "DB suite manifest mismatch: "),
  );
}

export default defineProject({
  root,
  resolve: {
    alias: {
      "@meridian/contracts/runtime": fileURLToPath(
        new URL("../../packages/contracts/src/runtime/index.ts", import.meta.url),
      ),
      "@meridian/contracts/threads": fileURLToPath(
        new URL("../../packages/contracts/src/threads/index.ts", import.meta.url),
      ),
      "@meridian/contracts/protocol": fileURLToPath(
        new URL("../../packages/contracts/src/protocol/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    name: "db",
    dir: root,
    environment: "node",
    pool: "forks",
    isolate: false,
    include: ["**/*.db.test.ts"],
    exclude: ["**/node_modules/**", "**/.{git,nx}/**"],
    setupFiles: [
      fileURLToPath(new URL("../../tools/ci/db-test-worker-setup.ts", import.meta.url)),
      fileURLToPath(new URL("server/test-support/db-test-file-setup.ts", import.meta.url)),
    ],
    fileParallelism: workerDatabaseUrls.length > 0,
    maxWorkers: databaseWorkers,
    // A timed-out hook's async DB work is not cancelled and overlaps the next test's destructive reset, so setup and cleanup get the same 30 s budget
    testTimeout: 30_000,
    hookTimeout: 30_000,
    sequence: { shuffle: true, hooks: "stack" },
    reporters: [
      "default",
      fileURLToPath(new URL("../../tools/ci/test-budget-reporter.ts", import.meta.url)),
      fileURLToPath(new URL("../../tools/ci/db-test-reporter.ts", import.meta.url)),
    ],
  },
});
