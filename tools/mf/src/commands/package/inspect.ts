import {
  type InspectImportRequest,
  type InspectImportResponse,
  inspectImportResponseSchema,
} from "@meridian/contracts/agents";
import { CliError, usageError } from "../../core/cli-error";
import {
  type CommandContext,
  type CommandSpec,
  flag,
  requirePositional,
  stringOption,
} from "../../core/command";
import { jsonResponse, type Session } from "../../core/session";
import { resolveProjectId } from "../project/resolve";

type Review = Extract<InspectImportResponse, { ok: true }>;

export async function inspect(session: Session, request: InspectImportRequest): Promise<Review> {
  const result = await session.request("POST", "/api/agents/imports/inspect", request, {
    timeoutMs: 65_000,
    decode: jsonResponse(inspectImportResponseSchema),
  });
  if (!result.ok) throw new CliError("http_error", result.error.message, { details: result.error });
  return result;
}

export const packageLevelOptions = {
  "all-projects": {
    type: "boolean",
    description: "Target ~/.mars/ instead of the project",
  },
  project: { type: "string", description: "Project ID (defaults to the oldest project)" },
} satisfies CommandSpec["options"];

export async function packageScope(ctx: CommandContext, session: Session) {
  const project = stringOption(ctx, "project");
  if (flag(ctx, "all-projects")) {
    if (project) throw usageError("--project cannot be used with --all-projects");
    return { level: "user" } as const;
  }
  return { level: "project", projectId: await resolveProjectId(session, project) } as const;
}

function shape(files: NonNullable<Review["tree"]>["files"], depth: number): string[] {
  const dirs = new Map<string, { files: number; bytes: number }>();
  for (const { path, bytes } of files) {
    const parts = path.split("/").slice(0, -1);
    const key = parts.slice(0, depth).join("/") || ".";
    const entry = dirs.get(key) ?? { files: 0, bytes: 0 };
    entry.files += 1;
    entry.bytes += bytes;
    dirs.set(key, entry);
  }
  return [...dirs]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dir, { files: count, bytes }]) => `  ${dir}/  ${count} files, ${bytes} bytes`);
}

export const packageInspectCommand: CommandSpec = {
  path: ["package", "inspect"],
  summary: "Review what a GitHub package would import and print its tree",
  args: "<url>",
  route: "POST /api/agents/imports/inspect",
  options: {
    ...packageLevelOptions,
    depth: { type: "string", description: "Directory levels in the printed shape (default 2)" },
    files: { type: "boolean", description: "List every file" },
  },
  examples: [
    "./mf package inspect https://github.com/anthropics/skills",
    "./mf package inspect https://github.com/haowjy/creative-writing-skills",
  ],
  async run(ctx) {
    const depth = Number(stringOption(ctx, "depth") ?? 2);
    const url = requirePositional(ctx, 0, "<url>");
    const session = await ctx.session();
    const review = await inspect(session, {
      url,
      includeTree: true,
      ...(await packageScope(ctx, session)),
    });
    const { tree } = review;
    if (!tree) throw new CliError("http_error", "The server left the file tree out of the review.");
    ctx.out.result(review, ({ revision, title, items, leftOut, findings }) =>
      [
        `${tree.repo} @ ${revision.commit}`,
        `release: ${revision.version ?? "(none)"}  path: ${revision.path || "(root)"}`,
        `${tree.files.length} files, ${tree.files.reduce((sum, file) => sum + file.bytes, 0)} bytes`,
        `used: download ${tree.used.downloadBytes}, expanded ${tree.used.expandedBytes}, entries ${tree.used.entries}, ${tree.used.elapsedMs} ms`,
        ...(flag(ctx, "files")
          ? tree.files.map((file) => `  ${file.path}  ${file.bytes}`)
          : shape(tree.files, depth)),
        `${title}: ${items.length} importable items`,
        ...items.map((item) => `  ${item.kind}  ${item.name}  ${item.description}`),
        ...leftOut.map(({ path, reason }) => `  left out (${reason}): ${path}`),
        ...findings.map(
          ({ file, severity, message, restrictionLost }) =>
            `  ${restrictionLost ? "restriction lost" : severity}: ${file}: ${message}`,
        ),
      ].join("\n"),
    );
  },
};
