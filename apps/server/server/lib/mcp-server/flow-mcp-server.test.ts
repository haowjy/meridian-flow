import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { UserId } from "@meridian/contracts/runtime";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createInMemoryEventSink } from "../../domains/observability/index.js";
import { createInMemoryUserRepository } from "../../domains/projects/index.js";
import { provisionAuthenticatedUser, type ResolvedExternalUser } from "../auth.js";
import {
  createFlowMcpServer,
  type FlowMcpServerDeps,
  formatMcpChatHandle,
  spaceShortId,
} from "./flow-mcp-server.js";

describe("spaceShortId and formatMcpChatHandle", () => {
  it("uses a 4-char lowercase hex prefix when unique", () => {
    const id = "A3F2-1234-4000-8000-000000000001";
    expect(spaceShortId(id, [id])).toBe("a3f2");
    expect(formatMcpChatHandle(id, "c14", [id])).toBe("a3f2:c14");
    expect(formatMcpChatHandle(id, "c14", [id, "9d01-0000-4000-8000-000000000002"])).toBe(
      "a3f2:c14",
    );
  });

  it("extends the prefix to the shortest unique length on collision", () => {
    const a = "a3f21000-0000-4000-8000-000000000001";
    const b = "a3f29000-0000-4000-8000-000000000002";
    expect(spaceShortId(a, [a, b])).toBe("a3f21");
    expect(spaceShortId(b, [a, b])).toBe("a3f29");
    expect(formatMcpChatHandle(a, "c1", [a, b])).toBe("a3f21:c1");
    expect(formatMcpChatHandle(b, "c1", [a, b])).toBe("a3f29:c1");

    const c = "a3f210a0-0000-4000-8000-000000000003";
    expect(formatMcpChatHandle(a, "c2", [a, b, c])).toBe("a3f2100:c2");
    expect(formatMcpChatHandle(c, "c2", [a, b, c])).toBe("a3f210a:c2");
  });
});

describe("WorkOS first-connect MCP provisioning", () => {
  const issuerUrl = "https://auth.example.test";
  const resourceUrl = new URL("https://app.example.test/mcp");
  let jwksServer: HttpServer;
  let jwksUrl: string;
  let privateKey: CryptoKey;

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    const jwk = await exportJWK(pair.publicKey);
    const body = JSON.stringify({
      keys: [{ ...jwk, kid: "test-key-1", alg: "RS256", use: "sig" }],
    });
    jwksServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    });
    await new Promise<void>((resolve) => jwksServer.listen(0, "127.0.0.1", resolve));
    const addr = jwksServer.address() as AddressInfo;
    jwksUrl = `http://127.0.0.1:${addr.port}/jwks`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      jwksServer.close((err) => (err ? reject(err) : resolve())),
    );
  });

  async function mintWorkOsJwt(sub: string): Promise<string> {
    return new SignJWT({
      client_id: "https://claude.ai/oauth/web",
      sid: "sid_test_1",
    })
      .setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
      .setIssuer(issuerUrl)
      .setAudience(resourceUrl.href)
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  }

  function toolsListRequest(token: string): Request {
    return new Request("https://app.example.test/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
  }

  function createTestServer(options: {
    users: ReturnType<typeof createInMemoryUserRepository>;
    resolveWorkOsUser: (externalId: string) => Promise<ResolvedExternalUser | null>;
    onBootstrap?: (userId: UserId) => void;
    eventSink?: ReturnType<typeof createInMemoryEventSink>;
  }) {
    const eventSink = options.eventSink ?? createInMemoryEventSink();
    const server = createFlowMcpServer({
      tokens: { verify: () => null } as unknown as FlowMcpServerDeps["tokens"],
      users: options.users,
      provisionUser: (user) =>
        provisionAuthenticatedUser(user, {
          users: options.users,
          projects: {
            async ensureDefaultBootstrapReady(userId) {
              options.onBootstrap?.(userId);
              return true;
            },
            async ensureDefaultBootstrap() {
              return null;
            },
          },
          ensureWritingPack() {},
        }),
      resolveWorkOsUser: options.resolveWorkOsUser,
      projects: {} as FlowMcpServerDeps["projects"],
      workRepo: {} as FlowMcpServerDeps["workRepo"],
      threadRepos: {} as FlowMcpServerDeps["threadRepos"],
      blocks: {} as FlowMcpServerDeps["blocks"],
      documentEvidence: {} as FlowMcpServerDeps["documentEvidence"],
      workContext: {} as FlowMcpServerDeps["workContext"],
      notices: {} as FlowMcpServerDeps["notices"],
      agentRevisions: {} as FlowMcpServerDeps["agentRevisions"],
      agentCatalog: {} as FlowMcpServerDeps["agentCatalog"],
      toolRegistry: { getDefinitions: () => [] } as unknown as FlowMcpServerDeps["toolRegistry"],
      toolExecutor: {} as FlowMcpServerDeps["toolExecutor"],
      mediaResolver: {} as FlowMcpServerDeps["mediaResolver"],
      delivery: {} as FlowMcpServerDeps["delivery"],
      eventSink,
      connectedApps: {
        async verifyAndRecordAccess({ clientLabel }) {
          return { allowed: true, clientLabel: clientLabel ?? "Claude" };
        },
      },
      oauth: {
        resourceUrl,
        issuerUrl,
        jwksUrl,
        dangerouslyAllowInsecureIssuerUrl: true,
      },
      checkRateLimit() {},
    });
    return { server, eventSink };
  }

  it("provisions an unknown WorkOS user on first connect and skips lookup on subsequent requests", async () => {
    const users = createInMemoryUserRepository();
    const bootstrapped: UserId[] = [];
    const resolveWorkOsUser = vi.fn(async (externalId: string) => ({
      externalId,
      email: "first-connect@example.com",
      name: "Ada Lovelace",
      avatarUrl: null,
    }));
    const { server } = createTestServer({
      users,
      resolveWorkOsUser,
      onBootstrap: (userId) => bootstrapped.push(userId),
    });

    const token = await mintWorkOsJwt("user_workos_new");
    const first = await server.fetch(toolsListRequest(token));
    expect(first.status).toBe(200);
    expect(resolveWorkOsUser).toHaveBeenCalledTimes(1);
    expect(bootstrapped).toHaveLength(1);
    expect(await users.findByExternalId("user_workos_new")).toEqual({ id: bootstrapped[0] });

    const second = await server.fetch(toolsListRequest(token));
    expect(second.status).toBe(200);
    expect(resolveWorkOsUser).toHaveBeenCalledTimes(1);
  });

  it("returns 409 account_link_conflict when the WorkOS email belongs to another identity", async () => {
    const users = createInMemoryUserRepository();
    await users.ensureUser({
      externalId: "user_workos_existing",
      email: "taken@example.com",
      name: "Existing",
      avatarUrl: null,
    });
    const { server } = createTestServer({
      users,
      resolveWorkOsUser: async (externalId) => ({
        externalId,
        email: "taken@example.com",
        name: "Other",
        avatarUrl: null,
      }),
    });

    const res = await server.fetch(toolsListRequest(await mintWorkOsJwt("user_workos_other")));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      code: "account_link_conflict",
      error: expect.stringContaining("different sign-in identity"),
    });
  });

  it("returns 503 on transient WorkOS lookup failure, 401 on 404, and 403 when email is missing", async () => {
    const users = createInMemoryUserRepository();
    const eventSink = createInMemoryEventSink();
    let mode: "throw" | "not_found" | "no_email" = "throw";
    const { server } = createTestServer({
      users,
      eventSink,
      resolveWorkOsUser: async (externalId) => {
        if (mode === "throw") throw new Error("WorkOS 502");
        if (mode === "not_found") return null;
        return { externalId, email: "   ", name: null, avatarUrl: null };
      },
    });

    const token = await mintWorkOsJwt("user_workos_err");

    const transient = await server.fetch(toolsListRequest(token));
    expect(transient.status).toBe(503);
    expect(eventSink.events).toContainEqual(
      expect.objectContaining({ source: "mcp.auth", name: "workos_lookup.failed" }),
    );

    mode = "not_found";
    const deleted = await server.fetch(toolsListRequest(token));
    expect(deleted.status).toBe(401);
    expect(deleted.headers.get("www-authenticate")).toContain("resource_metadata=");

    mode = "no_email";
    const noEmail = await server.fetch(toolsListRequest(token));
    expect(noEmail.status).toBe(403);
  });
});
