import type { ProjectId, UserId } from "@meridian/contracts";
import type { McpBakedConnection } from "@meridian/contracts/mcp";
import { type Pin, toCatalogue } from "@meridian-flow/runtime/mcp";
import type { ConnectionRow, ConnectionStore } from "../ports/connection-store.js";
import type { McpConnections } from "./connection-service.js";
import { winners } from "./resolve-connections.js";

export interface ConnectionBake {
  bakedConnections: McpBakedConnection[];
  catalogue: string | null;
}

const HEADER =
  "Connections (not loaded). Before the first call to one of these tools, call mcp_describe with its name to read its arguments. Then call it with mcp_call.";

export const toolId = (connection: string, tool: string) => `${connection}/${tool}`;

function available(row: ConnectionRow): boolean {
  return (
    row.statusVersion !== row.settingsVersion || row.status === null || row.status === "connected"
  );
}

function catalogueOf(entries: readonly { baked: McpBakedConnection; pin: Pin }[]): string | null {
  if (entries.length === 0) return null;
  const tools = entries.flatMap(({ baked, pin }) =>
    pin.tools.map((tool) => ({ id: toolId(baked.name, tool.name), tool })),
  );
  return [HEADER, toCatalogue(tools)].join("\n\n");
}

export const connectionCatalogue = (name: string, pin: Pin): string =>
  toCatalogue(pin.tools.map((tool) => ({ id: toolId(name, tool.name), tool })));

export interface ConnectionBakeDeps {
  service: Pick<McpConnections, "resolve" | "checks">;
  store: Pick<ConnectionStore, "find" | "findPin">;
}

export function createConnectionBake(deps: ConnectionBakeDeps) {
  return {
    async forWriter(accountId: UserId, projectId: ProjectId | null): Promise<ConnectionBake> {
      const held = winners(await deps.service.resolve(accountId, projectId)).flatMap(({ item }) =>
        item.pin && available(item.row) ? [{ row: item.row, pin: item.pin }] : [],
      );
      const entries = held.map(({ row, pin }) => ({
        baked: {
          name: row.name,
          connectionId: row.id,
          pinId: pin.id,
          listing: "full" as const,
        },
        pin: pin.pin,
      }));
      return {
        bakedConnections: entries.map((entry) => entry.baked),
        catalogue: catalogueOf(entries),
      };
    },

    async fromHeld(
      accountId: UserId,
      held: readonly McpBakedConnection[],
    ): Promise<ConnectionBake> {
      const entries = (
        await Promise.all(
          held.map(async (connection) => {
            const [pin, stored] = await Promise.all([
              deps.store.findPin(connection.pinId),
              deps.store.find(accountId, connection.connectionId),
            ]);
            if (!pin || !stored || stored.row.deletedAt || !available(stored.row)) return [];
            return [
              {
                baked: {
                  name: connection.name,
                  connectionId: connection.connectionId,
                  pinId: connection.pinId,
                  listing: "full" as const,
                },
                pin: pin.pin,
              },
            ];
          }),
        )
      ).flat();
      return {
        bakedConnections: entries.map((entry) => entry.baked),
        catalogue: catalogueOf(entries),
      };
    },

    async saved(accountId: UserId, baked: readonly McpBakedConnection[]): Promise<void> {
      const rows = await Promise.all(
        baked.map(({ connectionId }) => deps.store.find(accountId, connectionId)),
      );
      deps.service.checks.startDue(rows.flatMap((stored) => (stored ? [stored.row] : [])));
    },
  };
}

export type ConnectionBaker = ReturnType<typeof createConnectionBake>;
