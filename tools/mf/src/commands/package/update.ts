import { randomUUID } from "node:crypto";
import {
  agentPackageFolder,
  agentPackageOf,
  undoAgentPackageResponseSchema,
  updateImportResponseSchema,
} from "@meridian/contracts/agents";
import { CliError } from "../../core/cli-error";
import { type CommandSpec, requirePositional } from "../../core/command";
import { jsonResponse } from "../../core/session";
import { packageLevelOptions, packageScope } from "./inspect";

async function destination(ctx: Parameters<CommandSpec["run"]>[0]) {
  const name = requirePositional(ctx, 0, "<folder>");
  const folder = agentPackageOf(name)?.folder ?? agentPackageFolder(name.replace(/\/+$/, ""));
  const session = await ctx.session();
  const scope = await packageScope(ctx, session);
  return { session, request: { ...scope, folder } };
}

export const packageUpdateCommand: CommandSpec = {
  path: ["package", "update"],
  summary: "Take upstream changes into the live Agent files and publish",
  args: "<folder>",
  route: "POST /api/agents/imports/update",
  examples: ["./mf package update creative-writing-skills --all-projects"],
  options: packageLevelOptions,
  async run(ctx) {
    const { session, request } = await destination(ctx);
    const commandId = randomUUID();
    const result = await session.request(
      "POST",
      "/api/agents/imports/update",
      { ...request, commandId },
      {
        timeoutMs: 120_000,
        decode: jsonResponse(updateImportResponseSchema),
      },
    );
    if (!result.ok)
      throw new CliError("http_error", result.error.message, { details: result.error });
    ctx.out.result({ ...result, commandId }, ({ status, packages }) =>
      status === "up-to-date"
        ? "Up to date"
        : packages
            .map(({ folder, change, ...files }) =>
              [
                `${folder}: ${change}`,
                ...Object.entries(files).flatMap(([kind, paths]) =>
                  paths.map((path) => `  ${kind}: ${path}`),
                ),
              ].join("\n"),
            )
            .join("\n"),
    );
  },
};

export const packageUndoCommand: CommandSpec = {
  path: ["package", "undo"],
  summary: "Undo a package command by its command ID",
  args: "<command-id>",
  route: "POST /api/agents/undo",
  examples: ["./mf package undo <command-id>"],
  async run(ctx) {
    const originalCommandId = requirePositional(ctx, 0, "<command-id>");
    const session = await ctx.session();
    const result = await session.request(
      "POST",
      "/api/agents/undo",
      { commandId: randomUUID(), originalCommandId },
      { timeoutMs: 120_000, decode: jsonResponse(undoAgentPackageResponseSchema) },
    );
    ctx.out.result(result, ({ changed, kept }) =>
      changed
        ? kept
          ? `Undone; kept ${kept} later changes`
          : "Undone"
        : kept
          ? `Nothing undone; kept ${kept} later changes`
          : "Nothing to undo",
    );
  },
};
