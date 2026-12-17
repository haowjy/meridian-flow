#!/usr/bin/env node
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import writerDistro from "./writer-distro/version.json" with { type: "json" };

const DEFAULT_CPU = 2;
const DEFAULT_MEMORY_MIB = 2048;
const DEFAULT_KEEP_GOLDENS = 2;
const SMOKE_COMMAND = "command -v node typst uv pandoc >/dev/null";

async function loadFlyModule() {
  try {
    return await import("@meridian-flow/runtime/sandbox/fly");
  } catch {
    const requireFromServer = createRequire(
      new URL("../../apps/server/package.json", import.meta.url),
    );
    return import(
      pathToFileURL(requireFromServer.resolve("@meridian-flow/runtime/sandbox/fly")).href
    );
  }
}

function parseArgs(argv) {
  const args = {};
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
    } else if (token === "--keep" && argv[i + 1]) {
      args.keep = Number(argv[++i]);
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
    "Usage: node tools/sandbox/prepare-fly-image.mjs --prefix <prefix> [--env <env>] [--image <ref>] [--cpu <n>] [--memory-mib <n>] [--keep <n>] [--base-url <url>]\n" +
      "Requires FLY_SPRITES_ADMIN_TOKEN in the environment.",
  );
  process.exit(0);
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
const cpu = Number.isFinite(args.cpu) && args.cpu > 0 ? args.cpu : DEFAULT_CPU;
const memoryMiB =
  Number.isFinite(args.memoryMiB) && args.memoryMiB > 0 ? args.memoryMiB : DEFAULT_MEMORY_MIB;
const keepGoldens = Number.isFinite(args.keep) && args.keep > 0 ? args.keep : DEFAULT_KEEP_GOLDENS;
const baseUrl = (args.baseUrl || process.env.FLY_SPRITES_BASE_URL || "").trim() || undefined;

const { prepareImage } = await loadFlyModule();

console.log(
  `Preparing golden Fly Sprite for ${image} (prefix=${namePrefix}, env=${env}, cpu=${cpu}, memoryMiB=${memoryMiB}, keep=${keepGoldens})...`,
);
const result = await prepareImage({
  image,
  cpu,
  memoryMiB,
  namePrefix,
  labels: { app: "meridian-flow", env },
  smokeCommand: SMOKE_COMMAND,
  keepGoldens,
  token,
  ...(baseUrl ? { baseUrl } : {}),
});
console.log(
  `Golden Fly Sprite ready: ${result.goldenName} (checkpoint=${result.checkpointId}, created=${result.created}, pruned=${result.pruned.length})`,
);
