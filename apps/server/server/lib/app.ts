import { convertLegacySourceAgentsMd } from "../domains/context/index.js";
import { createImportObjectSweeper } from "../domains/import/index.js";
import { emitEvent } from "../domains/observability/index.js";
import { listenForThreadEvents } from "../domains/threads/adapters/drizzle/event-relay.js";
import { type AppServices, createProductionApp } from "./compose.js";
import { getDb } from "./db.js";
import { createEventSinkFromEnv } from "./event-sink-factory.js";
import { getOrBindProcessObservability } from "./observability.js";
import {
  isProcessStopping,
  registerProcessShutdownCallback,
  settleCleanups,
} from "./process-shutdown.js";
import { startRecoveryScheduler } from "./recovery-scheduler.js";

const RETENTION_PURGE_INTERVAL_MS = 60 * 60 * 1_000;
const DOCUMENT_DERIVATION_RECONCILE_MS = 5 * 60 * 1_000;
const CURATED_SYNC_INTERVAL_MS = 30 * 60 * 1_000;
const WAKE_SWEEP_INTERVAL_MS = 30_000;

let initPromise: Promise<AppServices> | undefined;

function assertAppRunning(): void {
  if (isProcessStopping()) throw new Error("Server is shutting down");
}

async function createAppServices(): Promise<AppServices> {
  const db = getDb();
  const releases: Array<() => Promise<void>> = [];
  registerProcessShutdownCallback(async () => {
    try {
      await settleCleanups(releases);
    } finally {
      await db.close();
    }
  });

  function acquire<T>(start: () => Promise<T>, release: (resource: T) => Promise<void>) {
    const resource = Promise.resolve().then(start);
    // Each listener is released when it arrives, even if one of its siblings fails first.
    releases.push(() => resource.then(release, () => {}));
    return resource;
  }

  const observability = getOrBindProcessObservability(createEventSinkFromEnv);
  const eventSink = observability.sink;
  const { app, listenForFileAccessChanges, listenForTreeChanges } = await acquire(
    () =>
      createProductionApp({
        db,
        eventSink,
        eventQuery: observability.eventQuery,
        environment: process.env,
      }),
    ({ app }) => app.shutdown(),
  );
  assertAppRunning();

  type Listener = Awaited<ReturnType<typeof listenForThreadEvents>>;
  const unlisten = (listener: Listener) => listener.unlisten();
  await Promise.all([
    acquire(() => listenForThreadEvents({ db, eventHub: app.threadEventHub, eventSink }), unlisten),
    acquire(listenForFileAccessChanges, unlisten),
    acquire(listenForTreeChanges, unlisten),
  ]);
  assertAppRunning();

  const convertedAgentsMd = await convertLegacySourceAgentsMd({
    db,
    tree: app.treeLists,
    documentSync: app.documentSync,
  });
  if (convertedAgentsMd > 0) {
    emitEvent(eventSink, {
      level: "info",
      source: "plugins.startup",
      name: "legacy_agents_md.converted",
      payload: { count: convertedAgentsMd },
    });
  }
  assertAppRunning();

  const scheduler = startRecoveryScheduler(
    [
      {
        name: "import-object-sweep",
        delayMs: WAKE_SWEEP_INTERVAL_MS,
        run: createImportObjectSweeper(db, app.objectStore, app.documentSync),
      },
      {
        name: "upload-sweep",
        delayMs: RETENTION_PURGE_INTERVAL_MS,
        run: () => app.uploadIntake.sweepAbandoned(),
      },
      {
        name: "import-organize",
        delayMs: WAKE_SWEEP_INTERVAL_MS,
        run: app.importOrganizer.runPass,
      },
      { name: "wake-scan", delayMs: WAKE_SWEEP_INTERVAL_MS, run: app.recovery.scanWakes },
      { name: "orphan-repair", delayMs: WAKE_SWEEP_INTERVAL_MS, run: app.recovery.repairOrphans },
      {
        name: "mcp-removed-purge",
        delayMs: RETENTION_PURGE_INTERVAL_MS,
        run: () => app.mcpConnections.purgeRemoved(),
      },
      { name: "work-purge", delayMs: RETENTION_PURGE_INTERVAL_MS, run: app.recovery.purgeWorks },
      {
        name: "document-purge",
        delayMs: RETENTION_PURGE_INTERVAL_MS,
        run: app.recovery.purgeDocuments,
      },
      {
        name: "discard-purge",
        delayMs: RETENTION_PURGE_INTERVAL_MS,
        run: app.recovery.purgeDiscards,
      },
      {
        name: "report-publication",
        delayMs: WAKE_SWEEP_INTERVAL_MS,
        run: app.recovery.publishReports,
      },
      {
        name: "document-derivations",
        delayMs: DOCUMENT_DERIVATION_RECONCILE_MS,
        run: app.documentSync.documentDerivations.sweep,
      },
      {
        name: "curated-sync",
        delayMs: CURATED_SYNC_INTERVAL_MS,
        run: async (signal) => (await app.marketplace.syncCurated(signal)).published.length,
      },
    ],
    eventSink,
  );
  releases.push(async () => {
    if (!(await scheduler.stop()))
      throw new Error("Recovery lanes did not drain before their deadline");
  });
  app.laneWake.bind((lane) => scheduler.wake(lane));
  return app;
}

export type { AppServices } from "./compose.js";

export async function getApp(): Promise<AppServices> {
  assertAppRunning();
  initPromise ??= createAppServices();
  return initPromise;
}
