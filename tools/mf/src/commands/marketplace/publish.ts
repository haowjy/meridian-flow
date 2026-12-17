import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  adminPublishResponseSchema,
  MAX_IMPORT_UPLOAD_BYTES,
  SKIPPED_DIRECTORIES,
} from "@meridian/contracts/agents";
import { zipSync } from "fflate";
import { usageError } from "../../core/cli-error";
import { type CommandSpec, requirePositional, stringOption } from "../../core/command";
import { jsonResponse } from "../../core/session";
import {
  formatPublishResult,
  marketplaceCatalogOptions,
  readAdminToken,
  readCatalogOptions,
} from "./shared";

function walkFolder(rootDir: string): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = Object.create(null);
  let totalBytes = 0;
  let count = 0;

  function visit(currentDir: string, prefix: string) {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        visit(path.join(currentDir, entry.name), `${prefix}${entry.name}/`);
      } else if (entry.isFile()) {
        const fullPath = path.join(currentDir, entry.name);
        const bytes = readFileSync(fullPath);
        totalBytes += bytes.byteLength;
        count += 1;
        if (totalBytes > MAX_IMPORT_UPLOAD_BYTES) {
          throw usageError(`Folder exceeds ${MAX_IMPORT_UPLOAD_BYTES} bytes.`);
        }
        if (count > 20_000) {
          throw usageError("Folder has more than 20,000 files.");
        }
        files[`${prefix}${entry.name}`] = new Uint8Array(bytes);
      }
    }
  }

  visit(rootDir, "");
  if (count === 0) throw usageError(`Folder has no files: ${rootDir}`);
  return files;
}

function readArchiveBytes(targetPath: string): { fileName: string; bytes: Uint8Array } {
  const resolved = path.resolve(targetPath);
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(resolved);
  } catch (error) {
    throw usageError(
      `Cannot read ${targetPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (stats.isDirectory()) {
    const zipped = zipSync(walkFolder(resolved), { level: 0, mtime: new Date(2000, 0, 1) });
    if (zipped.byteLength > MAX_IMPORT_UPLOAD_BYTES) {
      throw usageError(`Packed archive exceeds ${MAX_IMPORT_UPLOAD_BYTES} bytes.`);
    }
    return { fileName: `${path.basename(resolved)}.zip`, bytes: zipped };
  }

  if (stats.isFile()) {
    if (stats.size > MAX_IMPORT_UPLOAD_BYTES) {
      throw usageError(`Archive exceeds ${MAX_IMPORT_UPLOAD_BYTES} bytes.`);
    }
    return { fileName: path.basename(resolved), bytes: new Uint8Array(readFileSync(resolved)) };
  }

  throw usageError(`Expected a folder or .zip file: ${targetPath}`);
}

export const marketplacePublishCommand: CommandSpec = {
  path: ["marketplace", "publish"],
  summary: "Publish a local folder or .zip archive to the curated marketplace",
  args: "<folder|zip>",
  route: "POST /api/agents/marketplace/admin/publish",
  options: {
    slug: { type: "string", description: "Package slug (defaults to folder/zip basename)" },
    version: { type: "string", description: "Strict semver version without leading v (required)" },
    ...marketplaceCatalogOptions,
  },
  examples: [
    './mf marketplace publish ./my-pack --slug my-pack --version 1.0.0 --title "My Pack" --summary "Short summary" --category writing --author "Meridian"',
    "./mf marketplace publish ./my-pack.zip --slug my-pack --version 1.0.1",
  ],
  async run(ctx) {
    const target = requirePositional(ctx, 0, "<folder|zip>");
    const version = stringOption(ctx, "version");
    if (!version) throw usageError("--version is required (strict semver without leading v).");

    const rawSlug =
      stringOption(ctx, "slug") ??
      path
        .basename(path.resolve(target))
        .replace(/\.zip$/i, "")
        .toLowerCase();
    const token = readAdminToken(ctx);
    const { fileName, bytes } = readArchiveBytes(target);

    const metadata = {
      slug: rawSlug,
      version,
      ...readCatalogOptions(ctx),
    };

    const form = new FormData();
    form.set("request", JSON.stringify(metadata));
    form.set("archive", new Blob([new Uint8Array(bytes)], { type: "application/zip" }), fileName);

    const encoded = new Response(form);
    const contentType = encoded.headers.get("content-type");
    if (!contentType) throw usageError("Could not encode multipart upload.");
    const rawBytes = new Uint8Array(await encoded.arrayBuffer());

    const session = await ctx.session();
    const result = await session.request(
      "POST",
      "/api/agents/marketplace/admin/publish",
      undefined,
      {
        timeoutMs: 120_000,
        headers: { authorization: `Bearer ${token}` },
        rawBody: { bytes: rawBytes, contentType },
        decode: jsonResponse(adminPublishResponseSchema),
      },
    );

    ctx.out.result(result, formatPublishResult);
  },
};
