import { randomUUID } from "node:crypto";
import { importPackageResponseSchema } from "@meridian/contracts/agents";
import { CliError } from "../../core/cli-error";
import { type CommandSpec, requirePositional } from "../../core/command";
import { jsonResponse } from "../../core/session";
import { inspect, packageLevelOptions, packageScope } from "./inspect";

export const packageImportCommand: CommandSpec = {
  path: ["package", "import"],
  summary:
    "Import a package from a URL into the project's or account's live Agent files and save it",
  args: "<url>",
  route: "POST /api/agents/imports",
  options: packageLevelOptions,
  examples: [
    "./mf package import https://github.com/anthropics/skills",
    "./mf package import https://github.com/mattpocock/skills --all-projects",
  ],
  async run(ctx) {
    const url = requirePositional(ctx, 0, "<url>");
    const session = await ctx.session();
    const scope = await packageScope(ctx, session);
    const { revision, level } = await inspect(session, { url, ...scope });
    const commandId = randomUUID();
    const result = await session.request(
      "POST",
      "/api/agents/imports",
      { commandId, source: { kind: "url", url, revision }, ...scope, level },
      {
        timeoutMs: 120_000,
        decode: jsonResponse(importPackageResponseSchema),
      },
    );
    if (!result.ok)
      throw new CliError("http_error", result.error.message, { details: result.error });
    ctx.out.result({ ...result, commandId }, (reply) =>
      reply.status !== "imported"
        ? reply.status === "up-to-date"
          ? "Up to date"
          : reply.packages.map(({ folder, change }) => `${folder}: ${change}`).join("\n")
        : reply.packages
            .flatMap(({ level, folder, outcome }) => [
              `${level === "user" ? "~/" : ""}.mars/${folder}: ${outcome.outcome} (${outcome.changes.length} saved changes)`,
              ...outcome.findings.map(
                ({ file, severity, message }) => `  ${severity}: ${file}: ${message}`,
              ),
            ])
            .join("\n"),
    );
  },
};
