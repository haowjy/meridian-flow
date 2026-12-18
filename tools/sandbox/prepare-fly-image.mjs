#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import sandboxResources from "./sandbox-resources.json" with { type: "json" };
import writerDistro from "./writer-distro/version.json" with { type: "json" };

const SMOKE_COMMAND =
  'command -v node typst uv pandoc magick ffmpeg piper harper-cli epubcheck java gs qpdf tar >/dev/null && test -n "$PIPER_VOICE" && test -f "$PIPER_VOICE" && python3 -c "import mammoth, docx, ebooklib, PIL, mutagen, pandas, piper"';

async function loadFlyModule() {
  try {
    return await import("@meridian-flow/runtime/sandbox/fly");
  } catch (error) {
    const isDirectMissing =
      error?.code === "ERR_MODULE_NOT_FOUND" &&
      typeof error.message === "string" &&
      error.message.includes("'@meridian-flow/runtime");
    if (!isDirectMissing) {
      throw error;
    }
    const requireFromServer = createRequire(
      new URL("../../apps/server/package.json", import.meta.url),
    );
    return import(
      pathToFileURL(requireFromServer.resolve("@meridian-flow/runtime/sandbox/fly")).href
    );
  }
}

function readGitJson(ref, repoPath) {
  try {
    const raw = execFileSync("git", ["show", `${ref}:${repoPath}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readSpecFromGit(ref) {
  const trimmed = ref?.trim();
  if (!trimmed) return null;
  const distro = readGitJson(trimmed, "tools/sandbox/writer-distro/version.json");
  if (!distro || typeof distro.image !== "string" || distro.version == null) {
    return null;
  }
  const resources = readGitJson(trimmed, "tools/sandbox/sandbox-resources.json");
  const cpu =
    Number.isFinite(resources?.cpu) && resources.cpu > 0
      ? resources.cpu
      : Number.isFinite(distro.cpu) && distro.cpu > 0
        ? distro.cpu
        : sandboxResources.cpu;
  const memoryMiB =
    Number.isFinite(resources?.memoryMiB) && resources.memoryMiB > 0
      ? resources.memoryMiB
      : Number.isFinite(distro.memoryMiB) && distro.memoryMiB > 0
        ? distro.memoryMiB
        : sandboxResources.memoryMiB;
  return {
    image: `${distro.image}:${distro.version}`,
    cpu,
    memoryMiB,
  };
}

function parseArgs(argv) {
  const args = { keep: [], keepFromGit: [] };
  const next = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--prefix") {
      args.prefix = next(i, token);
      i += 1;
    } else if (token === "--image") {
      args.image = next(i, token);
      i += 1;
    } else if (token === "--env") {
      args.env = next(i, token);
      i += 1;
    } else if (token === "--cpu") {
      args.cpu = Number(next(i, token));
      i += 1;
    } else if (token === "--memory-mib") {
      args.memoryMiB = Number(next(i, token));
      i += 1;
    } else if (token === "--from-git") {
      args.fromGit = next(i, token);
      i += 1;
    } else if (token === "--prune") {
      args.prune = true;
    } else if (token === "--keep") {
      for (const item of next(i, token).split(",")) {
        const trimmed = item.trim();
        if (trimmed) args.keep.push(trimmed);
      }
      i += 1;
    } else if (token === "--keep-from-git") {
      const trimmed = next(i, token).trim();
      if (trimmed) args.keepFromGit.push(trimmed);
      i += 1;
    } else if (token === "--base-url") {
      args.baseUrl = next(i, token);
      i += 1;
    } else if (token === "-h" || token === "--help") {
      args.help = true;
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(
    "Usage:\n" +
      "  Prepare: node tools/sandbox/prepare-fly-image.mjs --prefix <prefix> [--env <env>] [--from-git <ref>] [--image <ref>] [--cpu <n>] [--memory-mib <n>] [--base-url <url>]\n" +
      "  Prune:   node tools/sandbox/prepare-fly-image.mjs --prune --prefix <prefix> [--from-git <ref>] [--keep <golden-name-or-image>]... [--keep-from-git <ref>]... [--cpu <n>] [--memory-mib <n>] [--base-url <url>]\n" +
      "Requires FLY_SPRITES_ADMIN_TOKEN in the environment.",
  );
  process.exit(0);
}

if (!args.prune && (args.keep.length > 0 || args.keepFromGit.length > 0)) {
  console.error("--keep / --keep-from-git are only valid with --prune");
  process.exit(1);
}

const token = process.env.FLY_SPRITES_ADMIN_TOKEN?.trim();
if (!token) {
  console.error("FLY_SPRITES_ADMIN_TOKEN is required");
  process.exit(1);
}

const env = (args.env || process.env.APP_ENV || "staging").trim().toLowerCase();
const rawPrefix = (args.prefix || process.env.FLY_SPRITES_PREFIX || "").trim();
if (!rawPrefix) {
  console.error("FLY_SPRITES_PREFIX or --prefix is required");
  process.exit(1);
}
const namePrefix = rawPrefix.endsWith("-") ? rawPrefix : `${rawPrefix}-`;

let baseSpec = {
  image: `${writerDistro.image}:${writerDistro.version}`,
  cpu: sandboxResources.cpu,
  memoryMiB: sandboxResources.memoryMiB,
};
if (args.fromGit) {
  const resolved = readSpecFromGit(args.fromGit);
  if (!resolved) {
    console.error(
      `Could not read tools/sandbox/writer-distro/version.json from git ref "${args.fromGit}"`,
    );
    process.exit(1);
  }
  baseSpec = resolved;
}

const image = (args.image || process.env.SANDBOX_IMAGE || baseSpec.image).trim();
const cpu = Number.isFinite(args.cpu) && args.cpu > 0 ? args.cpu : baseSpec.cpu;
const memoryMiB =
  Number.isFinite(args.memoryMiB) && args.memoryMiB > 0 ? args.memoryMiB : baseSpec.memoryMiB;
const baseUrl = (args.baseUrl || process.env.FLY_SPRITES_BASE_URL || "").trim() || undefined;

const { prepareImage, pruneGoldens } = await loadFlyModule();

if (args.prune) {
  const goldenPrefix = `${namePrefix}g-`;
  const keep =
    args.keep.length > 0
      ? args.keep.map((entry) =>
          entry.startsWith(goldenPrefix) ? entry : { image: entry, cpu, memoryMiB },
        )
      : [{ image, cpu, memoryMiB }];
  for (const ref of args.keepFromGit) {
    const resolved = readSpecFromGit(ref);
    if (resolved) {
      keep.push(resolved);
    } else {
      console.log(`Skipping --keep-from-git "${ref}": no writer-distro config at that commit.`);
    }
  }

  console.log(`Pruning golden Fly Sprites under ${namePrefix} (keeping ${keep.length} spec(s))...`);
  const result = await pruneGoldens({
    namePrefix,
    keep,
    token,
    ...(baseUrl ? { baseUrl } : {}),
  });
  console.log(
    `Pruned ${result.pruned.length} golden Fly Sprite(s)${result.pruned.length > 0 ? `: ${result.pruned.join(", ")}` : "."}`,
  );
} else {
  console.log(
    `Preparing golden Fly Sprite for ${image} (prefix=${namePrefix}, env=${env}, cpu=${cpu}, memoryMiB=${memoryMiB})...`,
  );
  const result = await prepareImage({
    image,
    cpu,
    memoryMiB,
    namePrefix,
    labels: { app: "meridian-flow", env },
    smokeCommand: SMOKE_COMMAND,
    token,
    ...(baseUrl ? { baseUrl } : {}),
  });
  console.log(`Golden Fly Sprite ready: ${result.goldenName} (created=${result.created})`);
}
