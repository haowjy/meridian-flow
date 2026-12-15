import type { ConnectedAppsList, ConnectedAppView } from "@meridian/contracts/mcp";
import { defineEventHandler } from "nitro/h3";
import { requireAppUser } from "../../../lib/auth-gate.js";

export default defineEventHandler(async (event): Promise<ConnectedAppsList> => {
  const { app, user } = await requireAppUser(event);
  const rows = await app.connectedApps.listActive(user.userId);
  const apps: ConnectedAppView[] = rows.map((row) => ({
    id: row.id,
    clientId: row.clientId,
    clientLabel: row.clientLabel,
    connectedAt: row.connectedAt.toISOString(),
    lastUsedAt: row.lastUsedAt.toISOString(),
  }));
  return { apps };
});
