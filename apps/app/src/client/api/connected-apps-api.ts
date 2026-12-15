import type { ConnectedAppId, ConnectedAppsList, ConnectedAppView } from "@meridian/contracts/mcp";
import { deleteRequest, getJson } from "./http-client";

const CONNECTED_APPS = "/api/connected-apps";

export async function listConnectedApps(signal: AbortSignal): Promise<ConnectedAppView[]> {
  return (await getJson<ConnectedAppsList>(CONNECTED_APPS, { signal })).apps;
}

export async function disconnectConnectedApp(id: ConnectedAppId): Promise<void> {
  await deleteRequest(`${CONNECTED_APPS}/${encodeURIComponent(id)}`);
}
