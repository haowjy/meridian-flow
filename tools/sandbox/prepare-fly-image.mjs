#!/usr/bin/env node
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import writerDistro from "./writer-distro/version.json" with { type: "json" };

const requireFromServer = createRequire(new URL("../../apps/server/package.json", import.meta.url));
const { createFlySpritesSandboxBackend } = await import(
  pathToFileURL(requireFromServer.resolve("@meridian-flow/runtime/sandbox/fly")).href
);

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
    "Usage: node tools/sandbox/prepare-fly-image.mjs [--env <env>] [--prefix <prefix>] [--image <ref>] [--base-url <url>]\n" +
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
const rawPrefix = (args.prefix || process.env.FLY_SPRITES_PREFIX || `flow-writer-${env}-`).trim();
const namePrefix = rawPrefix.endsWith("-") ? rawPrefix : `${rawPrefix}-`;
const image = (
  args.image ||
  process.env.SANDBOX_IMAGE ||
  `${writerDistro.image}:${writerDistro.version}`
).trim();
const baseUrl = (args.baseUrl || process.env.FLY_SPRITES_BASE_URL || "").trim() || undefined;

const backend = createFlySpritesSandboxBackend({
  token,
  namePrefix,
  ...(baseUrl ? { baseUrl } : {}),
});

console.log(`Preparing golden Fly Sprite for ${image} (prefix=${namePrefix}, env=${env})...`);
await backend.prepareImage(image, { app: "meridian-flow", env });
console.log("Golden Fly Sprite is ready.");
