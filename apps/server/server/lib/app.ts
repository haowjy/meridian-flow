import { createImportObjectSweeper } from "../domains/import/index.js";
import { listenForThreadEvents } from "../domains/threads/adapters/drizzle/event-relay.js";
import { type AppServices, createProductionApp } from "./compose.js";
import { getDb } from "./db.js";
import { resolveWakeSweepIntervalMs } from "./env.js";
import { createEventSinkFromEnv } from "./event-sink-factory.js";
import { getOrBindProcessObservability } from "./observability.js";
import {
  isProcessStopping,
  registerProcessShutdownCallback,
  settleCleanups,
} from "./process-shutdown.js";
import { startRecoveryScheduler } from "./recovery-scheduler.js";

const SYSTEM_UPDATE_SWEEP_MS = 1_000;
const RETENTION_PURGE_INTERVAL_MS = 60 * 60 * 1_000;
const WAKE_SWEEP_INTERVAL_MS = resolveWakeSweepIntervalMs(process.env.WAKE_SWEEP_INTERVAL_MS);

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
      {
        name: "provider-credentials-removed-purge",
        delayMs: RETENTION_PURGE_INTERVAL_MS,
        run: () => app.providerCredentials.purgeRemoved(),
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
        name: "work-notices",
        delayMs: SYSTEM_UPDATE_SWEEP_MS,
        run: app.workContextNotices.sweepWorkNotices,
      },
      {
        name: "document-derivations",
        delayMs: 10000,
        run: app.documentSync.documentDerivations.sweep,
      },
    ],
    eventSink,
  );
  releases.push(async () => {
    if (!(await scheduler.stop()))
      throw new Error("Recovery lanes did not drain before their deadline");
  });
  app.organizeWake.bind(() => scheduler.wake("import-organize"));
  return app;
}

export type { AppServices } from "./compose.js";

export async function getApp(): Promise<AppServices> {
  assertAppRunning();
  initPromise ??= createAppServices();
  return initPromise;
}
