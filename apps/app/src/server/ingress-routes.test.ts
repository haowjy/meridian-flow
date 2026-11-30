import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { API_ROUTE_OWNERSHIP } from "./api-route-ownership";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (file: string) => readFileSync(`${repoRoot}${file}`, "utf8");

describe("the ingress and Dockerfiles follow the repository", () => {
  it("sends every app-owned API path to the app and every other API and ws path to the server", () => {
    const caddyfile = read("tools/deploy/ingress/Caddyfile");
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
    expect(serverPaths).toEqual(["/api/*", "/ws/*"]);
    for (const rule of API_ROUTE_OWNERSHIP) {
      if (rule.owner === "server") expect(rule.path).toMatch(/^\/(api|ws)\//);
    }
  });

  it("builds on the Node version in .tool-versions", () => {
    const pinned = read(".tool-versions").match(/^node (\S+)/m)?.[1];
    for (const service of ["server", "app", "www"]) {
      const from = [...read(`apps/${service}/Dockerfile`).matchAll(/^FROM node:(\S+?)-/gm)];
      expect(from.length, `${service} Dockerfile`).toBeGreaterThan(0);
      for (const [, version] of from) expect(version).toBe(pinned);
    }
  });
});
