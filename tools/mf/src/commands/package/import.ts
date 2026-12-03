import { importPackageResponseSchema } from "@meridian/contracts/agents";
import { CliError, usageError } from "../../core/cli-error";
import { type CommandSpec, flag, requirePositional, stringOption } from "../../core/command";
import { jsonResponse } from "../../core/session";
import { resolveProjectId } from "../project/resolve";
import { inspect } from "./inspect";

export const packageImportCommand: CommandSpec = {
  path: ["package", "import"],
  summary: "Import a GitHub package into the project's or account's live Agent files and save it",
  args: "<url>",
  route: "POST /api/agents/imports",
  options: {
    "all-projects": {
      type: "boolean",
      description: "Import into ~/.agents/ instead of the project",
    },
    project: { type: "string", description: "Project ID (defaults to the oldest project)" },
  },
  examples: [
    "./mf package import https://github.com/anthropics/skills",
    "./mf package import https://github.com/mattpocock/skills --all-projects",
  ],
  async run(ctx) {
    const url = requirePositional(ctx, 0, "<url>");
    const level = flag(ctx, "all-projects") ? "user" : "project";
    const project = stringOption(ctx, "project");
    if (level === "user" && project)
      throw usageError("--project cannot be used with --all-projects");
    const session = await ctx.session();
    const projectId = level === "project" ? await resolveProjectId(session, project) : undefined;
    const { pin } = await inspect(session, { url, projectId });
    const result = await session.request(
      "POST",
      "/api/agents/imports",
      { url, pin, level, projectId },
      {
        timeoutMs: 120_000,
        decode: jsonResponse(importPackageResponseSchema),
      },
    );
    if (!result.ok)
      throw new CliError("http_error", result.error.message, { details: result.error });
    ctx.out.result(result, ({ packages }) =>
      packages
        .flatMap(({ level, folder, outcome }) => [
          `${level === "user" ? "~/" : ""}.agents/${folder}: ${outcome.outcome} (${outcome.changes.length} saved changes)`,
          ...outcome.findings.map(
            ({ file, severity, message }) => `  ${severity}: ${file}: ${message}`,
          ),
        ])
        .join("\n"),
    );
  },
};
