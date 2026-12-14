import { describe, expect, it } from "vitest";
import rootPackageJson from "../../../../package.json?raw";
import caddyfile from "../../../../tools/deploy/ingress/Caddyfile?raw";
import serverDockerfile from "../../../server/Dockerfile?raw";
import appDockerfile from "../../Dockerfile?raw";
import { API_ROUTE_OWNERSHIP } from "./api-route-ownership";

describe("the ingress and Dockerfiles follow the repository", () => {
  it("sends every app-owned API path to the app and every other API and ws path to the server", () => {
    const appPaths = caddyfile
      .match(/@app_api path (.+)/)?.[1]
      ?.trim()
      .split(/\s+/);
    const serverPaths = caddyfile
      .match(/@server path (.+)/)?.[1]
      ?.trim()
      .split(/\s+/);

    expect(appPaths?.sort()).toEqual(
      API_ROUTE_OWNERSHIP.filter((rule) => rule.owner === "app")
        .map((rule) => rule.path)
        .sort(),
    );
    expect(serverPaths).toEqual([
      "/api/*",
      "/ws/*",
      "/mcp",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/*",
    ]);
    for (const rule of API_ROUTE_OWNERSHIP) {
      if (rule.owner === "server") {
        expect(rule.path).toMatch(
          /^(\/(api|ws)\/|\/mcp$|\/\.well-known\/oauth-protected-resource)/,
        );
      }
    }
  });

  it("builds on the Node major required by package.json engines", () => {
    const { engines } = JSON.parse(rootPackageJson) as { engines?: { node?: string } };
    const major = engines?.node?.match(/(\d+)/)?.[1];
    expect(major).toBeTruthy();
    for (const [service, dockerfile] of [
      ["server", serverDockerfile],
      ["app", appDockerfile],
    ]) {
      const from = [...dockerfile.matchAll(/^FROM node:(\S+?)-/gm)];
      expect(from.length, `${service} Dockerfile`).toBeGreaterThan(0);
      for (const [, version] of from) expect(version.split(".")[0]).toBe(major);
      // Build and runtime stages must use the same Node tag (sharp native packages in server).
      expect(new Set(from.map(([, version]) => version)).size, `${service} Dockerfile`).toBe(1);
    }
  });
});
