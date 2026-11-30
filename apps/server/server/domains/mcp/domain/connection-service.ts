import { randomUUID } from "node:crypto";
import type { ProjectId, UserId } from "@meridian/contracts";
import {
  isMcpConnectionName,
  type McpConnectionId,
  type McpConnectionStatus,
  type McpConnectionView,
  type McpToolView,
  mcpAddressProblem,
} from "@meridian/contracts/mcp";
import {
  type Listing,
  type McpClient,
  pin as makePin,
  pinHash,
  type Server,
} from "@meridian-flow/runtime/mcp";
import type {
  ConnectionRow,
  ConnectionStore,
  PinWrite,
  StoredConnection,
} from "../ports/connection-store.js";
import { createConnectionChecks } from "./connection-checks.js";
import { type Resolved, resolveByName } from "./resolve-connections.js";
import type { TokenCipher } from "./token-cipher.js";

export class McpConnectionError extends Error {
  constructor(
    readonly code: "invalid" | "not_found",
    message: string,
  ) {
    super(message);
    this.name = "McpConnectionError";
  }
}

export interface McpConnectionsDeps {
  store: ConnectionStore;
  client: McpClient;
  cipher: TokenCipher;
  addressRefusal(url: URL): string | null;
  sessionKey(row: ConnectionRow): string;
  statusChanged(row: ConnectionRow): void;
  failed(cause: unknown, row: ConnectionRow): void;
  now?: () => Date;
}

const LIST_TIMEOUT_MS = 15_000;
export const REMOVED_RETENTION_MS = 30 * 24 * 60 * 60_000;

function toolViews(
  tools: readonly { name: string; listed: Record<string, unknown> }[],
): McpToolView[] {
  return tools.map(({ name, listed }) => ({
    name,
    description: typeof listed.description === "string" ? listed.description : "",
  }));
}

export function createMcpConnections(deps: McpConnectionsDeps) {
  function parseUrl(raw: unknown): string {
    if (typeof raw !== "string") throw new McpConnectionError("invalid", "Invalid address");
    let url: URL;
    try {
      url = new URL(raw.trim());
    } catch {
      throw new McpConnectionError("invalid", "Invalid address");
    }
    if (deps.addressRefusal(url)) {
      const problem = mcpAddressProblem(url);
      throw new McpConnectionError(
        "invalid",
        problem === "not_https"
          ? "Needs an https address"
          : problem === "not_port_443"
            ? "Needs port 443"
            : "Invalid address",
      );
    }
    url.hash = "";
    return url.toString();
  }

  const now = deps.now ?? (() => new Date());
  const checks = createConnectionChecks({
    store: deps.store,
    client: deps.client,
    statusChanged: deps.statusChanged,
    failed: deps.failed,
    now,
    loadServer: serverFor,
    async refreshPin(row, server) {
      const listing = await deps.client.list(server, { timeoutMs: LIST_TIMEOUT_MS });
      if ("tools" in listing) await recoverPin(row, listing);
    },
  });

  async function serverFor(
    row: ConnectionRow,
  ): Promise<{ server: Server } | { problem: "unreadable_token" }> {
    const sealed = await deps.store.readSealedToken(row.id, row.accountId);
    let token: string | undefined;
    if (sealed !== null) {
      try {
        token = deps.cipher.open(sealed, { connectionId: row.id, accountId: row.accountId });
      } catch {
        return { problem: "unreadable_token" };
      }
    }
    return {
      server: {
        key: deps.sessionKey(row),
        spec: {
          transport: "http",
          url: row.spec.url,
          ...(token !== undefined ? { auth: { token: async () => token } } : {}),
        },
      },
    };
  }

  function view(stored: StoredConnection, shadowedBy: McpConnectionId | null): McpConnectionView {
    const { row, pin } = stored;
    const known = row.statusVersion === row.settingsVersion;
    const status: McpConnectionStatus | null = known ? row.status : null;
    return {
      id: row.id,
      level: row.projectId ? "project" : "account",
      projectId: row.projectId,
      name: row.name,
      url: row.spec.url,
      tokenSet: stored.tokenSet,
      status,
      statusReason: known ? row.statusReason : null,
      checkedAt: known && row.checkFinishedAt ? row.checkFinishedAt.toISOString() : null,
      selectedToolNames: row.selectedToolNames,
      pin: pin
        ? {
            id: pin.id,
            pinnedAt: pin.pin.pinnedAt,
            server: { name: pin.pin.server.name, version: pin.pin.server.version },
            tools: toolViews(pin.pin.tools),
          }
        : null,
      shadowedBy,
    };
  }

  async function owned(accountId: UserId, id: McpConnectionId): Promise<StoredConnection> {
    const stored = await deps.store.find(accountId, id);
    if (!stored || stored.row.deletedAt)
      throw new McpConnectionError("not_found", "Connection not found.");
    return stored;
  }

  async function resolve(
    accountId: UserId,
    projectId: ProjectId | null,
  ): Promise<Resolved<StoredConnection>[]> {
    const levels = await deps.store.listLive(accountId, projectId);
    return resolveByName(levels, ({ row }) => row);
  }

  async function listTools(stored: StoredConnection): Promise<McpToolView[] | null> {
    const listing = await listingOf(stored);
    if (!listing) return null;
    if (stored.row.pinPending) await recoverPin(stored.row, listing);
    return toolViews(listing.tools.map((tool) => ({ name: String(tool.name), listed: tool })));
  }

  async function listingOf(stored: StoredConnection): Promise<Listing | null> {
    const loaded = await serverFor(stored.row);
    if ("problem" in loaded) return null;
    const outcome = await deps.client.list(loaded.server, { timeoutMs: LIST_TIMEOUT_MS });
    if ("tools" in outcome) return outcome;
    if (outcome.kind !== "aborted")
      void checks.check(stored.row).catch((cause) => deps.failed(cause, stored.row));
    return null;
  }

  function pinFrom(listing: Listing, selected: readonly string[]): PinWrite | null {
    const available = new Set(listing.tools.map((tool) => String(tool.name)));
    const names = selected.filter((name) => available.has(name));
    if (names.length === 0) return null;
    const pinnedAt = now().toISOString();
    let made = makePin(listing, { tools: names, pinnedAt });
    if ("problems" in made) {
      const invalid = new Set(made.problems.map((problem) => problem.tool));
      made = makePin(listing, { tools: names.filter((name) => !invalid.has(name)), pinnedAt });
    }
    return "pin" in made && made.pin.tools.length > 0
      ? { pin: made.pin, pinHash: pinHash(made.pin) }
      : null;
  }

  async function recoverPin(row: ConnectionRow, listing: Listing): Promise<void> {
    if (await deps.store.recoverPin(row, pinFrom(listing, row.selectedToolNames ?? [])))
      deps.statusChanged(row);
  }

  return {
    resolve,
    checks,
    serverFor,

    async list(accountId: UserId, projectId: ProjectId | null): Promise<McpConnectionView[]> {
      const resolved = await resolve(accountId, projectId);
      checks.startDue(resolved.map((entry) => entry.item.row));
      return resolved.map((entry) => view(entry.item, entry.shadowedBy));
    },

    async add(
      accountId: UserId,
      input: { name: string; url: string; token?: string; projectId?: ProjectId },
    ): Promise<{ connection: McpConnectionView; tools: McpToolView[] | null }> {
      if (!isMcpConnectionName(input.name)) throw new McpConnectionError("invalid", "Invalid name");
      const url = parseUrl(input.url);
      const id = randomUUID();
      const token = input.token?.trim();
      const added = await deps.store.add({
        id,
        accountId,
        projectId: input.projectId ?? null,
        name: input.name,
        spec: { transport: "http", url },
        sealedToken: token ? deps.cipher.seal(token, { connectionId: id, accountId }) : null,
      });
      const startedAt = now();
      const tools = await listTools(added);
      if (tools === null) await checks.check(added.row);
      else
        await deps.store.writeStatus({
          connectionId: id,
          version: 1,
          startedAt,
          status: "connected",
          reason: null,
          finishedAt: now(),
        });
      const fresh = (await deps.store.find(accountId, id)) ?? added;
      return { connection: view(fresh, null), tools };
    },

    async edit(
      accountId: UserId,
      id: McpConnectionId,
      change: { url?: string; token?: string },
    ): Promise<McpConnectionView> {
      const before = await owned(accountId, id);
      const url = change.url !== undefined ? parseUrl(change.url) : undefined;
      const spec =
        url !== undefined && url !== before.row.spec.url
          ? { transport: "http" as const, url }
          : undefined;
      const token = change.token?.trim();
      const sealedToken =
        change.token === undefined
          ? undefined
          : token
            ? deps.cipher.seal(token, { connectionId: id, accountId })
            : null;
      if (spec === undefined && sealedToken === undefined) return view(before, null);
      const after = await deps.store.edit(accountId, id, { spec, sealedToken });
      if (!after) throw new McpConnectionError("not_found", "Connection not found.");
      void deps.client.close(deps.sessionKey(before.row));
      deps.statusChanged(after.row);
      void checks.check(after.row).catch((cause) => deps.failed(cause, after.row));
      return view(after, null);
    },

    async tools(accountId: UserId, id: McpConnectionId) {
      const stored = await owned(accountId, id);
      const tools = await listTools(stored);
      const fresh = (await deps.store.find(accountId, id)) ?? stored;
      return { connection: view(fresh, null), tools };
    },

    async pin(
      accountId: UserId,
      id: McpConnectionId,
      toolNames: string[],
    ): Promise<McpConnectionView> {
      const stored = await owned(accountId, id);
      const names = [...new Set(toolNames)];
      const listing = names.length > 0 ? await listingOf(stored) : null;
      const listedPin = names.length === 0 ? null : listing ? pinFrom(listing, names) : undefined;
      await deps.store.saveSelection(stored.row, names, listedPin);
      deps.statusChanged(stored.row);
      return view((await deps.store.find(accountId, id)) ?? stored, null);
    },

    async remove(accountId: UserId, id: McpConnectionId): Promise<void> {
      const stored = await owned(accountId, id);
      await deps.store.setRemoved(stored.row, now());
      void deps.client.close(deps.sessionKey(stored.row));
      deps.statusChanged(stored.row);
    },

    async undo(accountId: UserId, id: McpConnectionId): Promise<McpConnectionView> {
      const stored = await deps.store.find(accountId, id);
      if (!stored) throw new McpConnectionError("not_found", "Connection not found.");
      await deps.store.setRemoved(stored.row, null);
      deps.statusChanged(stored.row);
      const fresh = (await deps.store.find(accountId, id)) ?? stored;
      checks.startDue([fresh.row]);
      return view(fresh, null);
    },

    async purgeRemoved(): Promise<number> {
      return deps.store.purgeRemovedBefore(new Date(now().getTime() - REMOVED_RETENTION_MS));
    },

    async tryAgain(accountId: UserId, id: McpConnectionId): Promise<McpConnectionView> {
      const stored = await owned(accountId, id);
      await checks.check(stored.row);
      return view((await deps.store.find(accountId, id)) ?? stored, null);
    },
  };
}

export type McpConnections = ReturnType<typeof createMcpConnections>;
