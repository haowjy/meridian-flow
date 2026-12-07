import { describe, expect, it } from "vitest";
import toolVersions from "../../../../.tool-versions?raw";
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
    expect(serverPaths).toEqual(["/api/*", "/ws/*"]);
    for (const rule of API_ROUTE_OWNERSHIP) {
      if (rule.owner === "server") expect(rule.path).toMatch(/^\/(api|ws)\//);
    }
  });

  it("builds on the Node version in .tool-versions", () => {
    const pinned = toolVersions.match(/^node (\S+)/m)?.[1];
    for (const [service, dockerfile] of [
      ["server", serverDockerfile],
      ["app", appDockerfile],
    ]) {
      const from = [...dockerfile.matchAll(/^FROM node:(\S+?)-/gm)];
      expect(from.length, `${service} Dockerfile`).toBeGreaterThan(0);
      for (const [, version] of from) expect(version).toBe(pinned);
    }
  });
});
