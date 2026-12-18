#!/usr/bin/env node
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import sandboxResources from "./sandbox-resources.json" with { type: "json" };
import writerDistro from "./writer-distro/version.json" with { type: "json" };

const SMOKE_COMMAND =
  'command -v node typst uv pandoc magick ffmpeg piper tar >/dev/null && test -n "$PIPER_VOICE" && test -f "$PIPER_VOICE" && python3 -c "import mammoth, docx, ebooklib, PIL, mutagen, pandas, piper"';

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

function parseArgs(argv) {
  const args = { keep: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--prefix" && argv[i + 1]) {
      args.prefix = argv[++i];
    } else if (token === "--image" && argv[i + 1]) {
      args.image = argv[++i];
    } else if (token === "--env" && argv[i + 1]) {
      args.env = argv[++i];
    } else if (token === "--cpu" && argv[i + 1]) {
      args.cpu = Number(argv[++i]);
    } else if (token === "--memory-mib" && argv[i + 1]) {
      args.memoryMiB = Number(argv[++i]);
    } else if (token === "--prune") {
      args.prune = true;
    } else if (token === "--keep" && argv[i + 1]) {
      for (const item of argv[++i].split(",")) {
        const trimmed = item.trim();
        if (trimmed) args.keep.push(trimmed);
      }
    } else if (token === "--base-url" && argv[i + 1]) {
      args.baseUrl = argv[++i];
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
      "  Prepare: node tools/sandbox/prepare-fly-image.mjs --prefix <prefix> [--env <env>] [--image <ref>] [--cpu <n>] [--memory-mib <n>] [--base-url <url>]\n" +
      "  Prune:   node tools/sandbox/prepare-fly-image.mjs --prune --prefix <prefix> [--keep <golden-name-or-image>]... [--cpu <n>] [--memory-mib <n>] [--base-url <url>]\n" +
      "Requires FLY_SPRITES_ADMIN_TOKEN in the environment.",
  );
  process.exit(0);
}

if (!args.prune && args.keep.length > 0) {
  console.error("--keep is only valid with --prune");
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
const image = (
  args.image ||
  process.env.SANDBOX_IMAGE ||
  `${writerDistro.image}:${writerDistro.version}`
).trim();
const cpu = Number.isFinite(args.cpu) && args.cpu > 0 ? args.cpu : sandboxResources.cpu;
const memoryMiB =
  Number.isFinite(args.memoryMiB) && args.memoryMiB > 0
    ? args.memoryMiB
    : sandboxResources.memoryMiB;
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
