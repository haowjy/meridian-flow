import type { Database } from "@meridian/database";
import { sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { EventSink } from "../../observability/index.js";
import { emitEvent, unknownToEventPayload } from "../../observability/index.js";
import {
  type FileAccessChange,
  type FileAccessChanges,
  fileAccessChangeWire,
} from "../ports/file-access-changes.js";

const CHANNEL = "file_access_changed";

function listeners() {
  const set = new Set<(change: FileAccessChange) => void>();
  return {
    subscribe(listener: (change: FileAccessChange) => void) {
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    deliver(change: FileAccessChange) {
      for (const listener of set) listener(change);
    },
  };
}

export type PgFileAccessChanges = FileAccessChanges & {
  listen(): Promise<{ unlisten: () => Promise<void> }>;
};

export function createPgFileAccessChanges(input: {
  db: Database;
  eventSink: EventSink;
}): PgFileAccessChanges {
  const local = listeners();
  return {
    subscribe: local.subscribe,
    async publish(change) {
      // NOTIFY inside the ambient transaction is delivered at its commit.
      await currentDrizzleDb(input.db).execute(
        sql`select pg_notify(${CHANNEL}, ${fileAccessChangeWire.encode(change)})`,
      );
    },
    listen() {
      return input.db.listen(CHANNEL, (payload) => {
        try {
          local.deliver(fileAccessChangeWire.decode(payload));
        } catch (cause) {
          emitEvent(input.eventSink, {
            level: "error",
            source: "file-policy.access-changes",
            name: "notification.failed",
            payload: { notification: payload, ...unknownToEventPayload(cause) },
          });
        }
      });
    },
  };
}

export function createLocalFileAccessChanges() {
  const local = listeners();
  return {
    subscribe: local.subscribe,
    async publish(change: FileAccessChange) {
      local.deliver(change);
    },
  };
}
