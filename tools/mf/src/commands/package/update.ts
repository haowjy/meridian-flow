import { randomUUID } from "node:crypto";
import { undoUpdateResponseSchema, updateImportResponseSchema } from "@meridian/contracts/agents";
import { CliError } from "../../core/cli-error";
import { type CommandSpec, requirePositional } from "../../core/command";
import { jsonResponse } from "../../core/session";
import { packageLevelOptions, packageScope } from "./inspect";

async function destination(ctx: Parameters<CommandSpec["run"]>[0]) {
  const name = requirePositional(ctx, 0, "<folder>");
  const folder = name.startsWith("packages/") ? name : `packages/${name}`;
  const session = await ctx.session();
  const scope = await packageScope(ctx, session);
  return { session, request: { ...scope, folder: folder.endsWith("/") ? folder : `${folder}/` } };
}

export const packageUpdateCommand: CommandSpec = {
  path: ["package", "update"],
  summary: "Take upstream changes into the live Agent files without saving",
  args: "<folder>",
  route: "POST /api/agents/imports/update",
  examples: ["./mf package update creative-writing-skills --all-projects"],
  options: packageLevelOptions,
  async run(ctx) {
    const { session, request } = await destination(ctx);
    const result = await session.request(
      "POST",
      "/api/agents/imports/update",
      { ...request, commandId: randomUUID() },
      {
        timeoutMs: 120_000,
        decode: jsonResponse(updateImportResponseSchema),
      },
    );
    if (!result.ok)
      throw new CliError("http_error", result.error.message, { details: result.error });
    ctx.out.result(result, ({ status, packages }) =>
      status === "up-to-date"
        ? "Up to date"
        : packages
            .map(({ folder, ...files }) =>
              [
                folder,
                ...Object.entries(files).flatMap(([kind, paths]) =>
                  paths.map((path) => `  ${kind}: ${path}`),
                ),
              ].join("\n"),
            )
            .join("\n"),
    );
  },
};

export const packageUndoUpdateCommand: CommandSpec = {
  path: ["package", "undo-update"],
  summary: "Undo the last update across the packages it changed without saving",
  args: "<folder>",
  route: "POST /api/agents/imports/update/undo",
  examples: ["./mf package undo-update creative-writing-skills --all-projects"],
  options: packageLevelOptions,
  async run(ctx) {
    const { session, request } = await destination(ctx);
    const result = await session.request(
      "POST",
      "/api/agents/imports/update/undo",
      { ...request, commandId: randomUUID() },
      {
        timeoutMs: 120_000,
        decode: jsonResponse(undoUpdateResponseSchema),
      },
    );
    if (!result.ok)
      throw new CliError("http_error", result.error.message, { details: result.error });
    ctx.out.result(result, ({ packages }) => `Undid update: ${packages.join(", ")}`);
  },
};
