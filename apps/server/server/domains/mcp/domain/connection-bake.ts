import type { ProjectId, UserId } from "@meridian/contracts";
import type { McpBakedConnection } from "@meridian/contracts/mcp";
import { type Pin, toCatalogue } from "@meridian-flow/runtime/mcp";
import type { ConnectionStore } from "../ports/connection-store.js";
import type { McpConnections } from "./connection-service.js";
import { resolveByName, winners } from "./resolve-connections.js";

export interface ConnectionBake {
  bakedConnections: McpBakedConnection[];
  catalogue: string | null;
}

const HEADER =
  "Connections (not loaded). mcp_describe with a tool's name reads its arguments; mcp_call calls it.";

export const toolId = (connection: string, tool: string) => `${connection}/${tool}`;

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
  store: Pick<ConnectionStore, "find" | "findPin" | "listLivePins">;
}

export function createConnectionBake(deps: ConnectionBakeDeps) {
  return {
    async forWriter(accountId: UserId, projectId: ProjectId | null): Promise<ConnectionBake> {
      const held = winners(await deps.service.resolve(accountId, projectId)).flatMap(({ item }) =>
        item.pin ? [{ row: item.row, pin: item.pin }] : [],
      );
      const entries = held.map(({ row, pin }) => ({
        baked: {
          name: row.name,
          connectionId: row.id,
          pinId: pin.id,
        },
        pin: pin.pin,
      }));
      return {
        bakedConnections: entries.map((entry) => entry.baked),
        catalogue: catalogueOf(entries),
      };
    },

    async current(accountId: UserId, projectId: ProjectId | null): Promise<McpBakedConnection[]> {
      const levels = await deps.store.listLivePins(accountId, projectId);
      return winners(
        resolveByName(levels, ({ connectionId, name }) => ({ id: connectionId, name })),
      ).flatMap(({ item: { name, connectionId, pinId } }) =>
        pinId ? [{ name, connectionId, pinId }] : [],
      );
    },

    async fromHeld(held: readonly McpBakedConnection[]): Promise<ConnectionBake> {
      const entries = await Promise.all(
        held.map(async (baked) => {
          const pin = await deps.store.findPin(baked.pinId);
          return pin ? [{ baked, pin: pin.pin }] : [];
        }),
      );
      return {
        bakedConnections: [...held],
        catalogue: catalogueOf(entries.flat()),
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
