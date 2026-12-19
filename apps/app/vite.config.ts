import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lingui } from "@lingui/vite-plugin";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { resolveReleaseId } from "../../tools/release/release-id.mjs";

import { apiHttpDevProxyPlugin } from "./dev/api-http-dev-proxy-plugin";
import { readOptionalEnvString } from "./src/core/env";
import { MELD_MODEL_SPEC } from "./src/core/prose-check/model-spec";
import { APP_SSR_NO_EXTERNAL } from "./src/server/ssr-no-external";

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(appRoot, "../..");
const loroBrowserShim = path.resolve(appRoot, "src/core/transport/loro-crdt-browser.ts");
const repoLogsDir = path.join(repoRoot, "logs");
const linguiConfigPath = fileURLToPath(new URL("./lingui.config.ts", import.meta.url));

const ortPackageDir = path.resolve(appRoot, "node_modules/onnxruntime-web");
const ortDistDir = path.join(ortPackageDir, "dist");
/** The `onnxruntime-web` entries `meld.worker.ts` imports, one per tier. */
const ORT_ENTRIES = ["./jspi", "./webgpu", "./wasm"] as const;

/**
 * The runtime files the pinned ORT entries fetch from `wasmPaths`, read from
 * the entries themselves so a version bump can't silently drop one (the
 * non-JSPI WebGPU entry wants `asyncify`, not `jsep`). Throws if one is missing.
 */
function requiredOrtRuntimeFiles(): string[] {
  const pkg = JSON.parse(fs.readFileSync(path.join(ortPackageDir, "package.json"), "utf8")) as {
    version: string;
    exports: Record<string, { import: Record<string, string> }>;
  };
  if (`/assets/ort-${pkg.version}/` !== MELD_MODEL_SPEC.ortWasmBasePath) {
    throw new Error(
      `onnxruntime-web ${pkg.version} does not match MELD_MODEL_SPEC.ortWasmBasePath ${MELD_MODEL_SPEC.ortWasmBasePath}`,
    );
  }
  const files = new Set<string>();
  for (const entry of ORT_ENTRIES) {
    for (const target of Object.values(pkg.exports[entry]?.import ?? {})) {
      const source = fs.readFileSync(path.join(ortPackageDir, target), "utf8");
      for (const [name] of source.matchAll(/ort-wasm-simd-threaded[\w.]*\.mjs/g)) {
        files.add(name);
        files.add(name.replace(/\.mjs$/, ".wasm"));
      }
    }
  }
  const missing = [...files].filter((name) => !fs.existsSync(path.join(ortDistDir, name)));
  if (files.size === 0 || missing.length > 0) {
    throw new Error(`onnxruntime-web runtime files missing: ${missing.join(", ") || "none found"}`);
  }
  return [...files].sort();
}

function ortStaticAssetsPlugin(): Plugin {
  const runtimeFiles = requiredOrtRuntimeFiles();
  const allowedFiles = new Set(runtimeFiles);
  const publicPrefix = MELD_MODEL_SPEC.ortWasmBasePath;

  return {
    name: "ort-static-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqPath = (req.url ?? "").split("?")[0] ?? "";
        if (!reqPath.startsWith(publicPrefix)) return next();
        const fileName = reqPath.slice(publicPrefix.length);
        if (!allowedFiles.has(fileName)) return next();
        res.setHeader(
          "Content-Type",
          fileName.endsWith(".wasm") ? "application/wasm" : "text/javascript; charset=utf-8",
        );
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        fs.createReadStream(path.join(ortDistDir, fileName)).pipe(res);
      });
    },
    generateBundle() {
      if (this.environment.name !== "client") return;
      for (const fileName of runtimeFiles) {
        this.emitFile({
          type: "asset",
          fileName: `${publicPrefix.slice(1)}${fileName}`,
          source: fs.readFileSync(path.join(ortDistDir, fileName)),
        });
      }
    },
  };
}

export default defineConfig(({ command, mode, isPreview }) => {
  const env = loadEnv(mode, repoRoot, "");
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
  const apiDevOrigin = readOptionalEnvString(process.env.MERIDIAN_API_ORIGIN);
  const releaseId = resolveReleaseId({ dev: command === "serve" });
  const sentryAuthToken = readOptionalEnvString(process.env.SENTRY_AUTH_TOKEN);
  if (command === "serve" && !isPreview && !process.env.VITEST && !apiDevOrigin) {
    throw new Error(
      "MERIDIAN_API_ORIGIN is not set. Start the app with `pnpm dev`, which sets it.",
    );
  }

  return {
    server: {
      host: "127.0.0.1",
      port: Number(process.env.PORT) || 3000,
      watch: {
        ignored: (watchedPath) =>
          watchedPath === repoLogsDir || watchedPath.startsWith(`${repoLogsDir}${path.sep}`),
      },
      strictPort: true,
      allowedHosts: [".localhost", ".ts.net"],
      proxy: apiDevOrigin
        ? {
            // No `changeOrigin`; the server's dev sign-in rule compares Origin with the Host the browser sent
            "/api/threads/ws": { target: apiDevOrigin, ws: true },
            "/ws/loro": { target: apiDevOrigin, ws: true },
          }
        : undefined,
    },
    resolve: {
      dedupe: ["loro-crdt"],
      tsconfigPaths: true,
    },
    optimizeDeps: {
      // The dependency scan doesn't crawl worker entries: found late, the detector worker's
      // tokenizer makes Vite re-optimize and reload the page right after the model download.
      include: ["@huggingface/tokenizers"],
      exclude: ["loro-crdt", "loro-crdt/web", "onnxruntime-web"],
    },
    plugins: [
      ortStaticAssetsPlugin(),
      {
        name: "loro-crdt-client-wasm",
        enforce: "pre",
        resolveId(source) {
          // One loro-crdt instance for app and packages (`instanceof LoroMap` depends on it),
          // loaded as a real .wasm asset via streaming instantiation; SSR/Vitest use Node's entry.
          if (this.environment.name === "client" && source === "loro-crdt") {
            return loroBrowserShim;
          }
          return null;
        },
      },
      ...(apiDevOrigin ? [apiHttpDevProxyPlugin(apiDevOrigin)] : []),
      tailwindcss(),
      tanstackStart({
        router: {
          routeTreeFileHeader: ["/* eslint-disable */", "// noinspection JSUnusedGlobalSymbols"],
        },
      }),
      viteReact(),
      lingui({
        configPath: linguiConfigPath,
        failOnCompileError: true,
        // Keep the source text in production: English and untranslated strings render from it
        macroTransform: { macro: { descriptorFields: "message" } },
      }),
      ...(process.env.VITEST
        ? []
        : [
            nitro({
              // loro-crdt's Node WASM glue requires `./snippets/.../inline0.js` via `String.raw`
              // and reads `loro_wasm_bg.wasm` from `__dirname`, so keep the full package external.
              traceDeps: ["loro-crdt*"],
            }),
          ]),
      ...(command === "build" && !process.env.VITEST && sentryAuthToken
        ? [
            sentryVitePlugin({
              authToken: sentryAuthToken,
              org: readOptionalEnvString(process.env.SENTRY_ORG),
              project: readOptionalEnvString(process.env.SENTRY_PROJECT),
              release: { name: releaseId },
              sourcemaps: { delete: true },
              telemetry: false,
            }),
          ]
        : []),
    ],
    environments: {
      ssr: {
        resolve: {
          noExternal: APP_SSR_NO_EXTERNAL,
        },
      },
    },
    define: {
      __MERIDIAN_RELEASE__: JSON.stringify(releaseId),
    },
    envDir: repoRoot,
    build: {
      sourcemap: command === "build" && sentryAuthToken ? "hidden" : false,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (
              id === loroBrowserShim ||
              (id.includes("node_modules") && id.includes("loro-crdt"))
            ) {
              return "collab-loro";
            }
          },
        },
      },
    },
  };
});
