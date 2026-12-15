import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { resolveReleaseId } from "../../tools/release/release-id.mjs";

import { apiHttpDevProxyPlugin } from "./dev/api-http-dev-proxy-plugin";
import { readOptionalEnvString } from "./src/core/env";
import { APP_SSR_NO_EXTERNAL } from "./src/server/ssr-no-external";

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(appRoot, "../..");
const loroBrowserShim = path.resolve(appRoot, "src/core/transport/loro-crdt-browser.ts");
const repoLogsDir = path.join(repoRoot, "logs");
const linguiConfigPath = fileURLToPath(new URL("./lingui.config.ts", import.meta.url));

const ORT_VERSION = "1.31.1";
const ORT_PUBLIC_PREFIX = `/assets/ort-${ORT_VERSION}/`;
const ORT_RUNTIME_FILES = [
  "ort-wasm-simd-threaded.jspi.mjs",
  "ort-wasm-simd-threaded.jspi.wasm",
  "ort-wasm-simd-threaded.jsep.mjs",
  "ort-wasm-simd-threaded.jsep.wasm",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
] as const;

function ortStaticAssetsPlugin(): Plugin {
  const ortDistDir = path.resolve(appRoot, "node_modules/onnxruntime-web/dist");
  const allowedFiles = new Set<string>(ORT_RUNTIME_FILES);

  return {
    name: "ort-static-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqPath = (req.url ?? "").split("?")[0] ?? "";
        if (!reqPath.startsWith(ORT_PUBLIC_PREFIX)) return next();
        const fileName = reqPath.slice(ORT_PUBLIC_PREFIX.length);
        if (!allowedFiles.has(fileName)) return next();
        const filePath = path.join(ortDistDir, fileName);
        if (!fs.existsSync(filePath)) return next();
        res.setHeader(
          "Content-Type",
          fileName.endsWith(".wasm") ? "application/wasm" : "text/javascript; charset=utf-8",
        );
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        fs.createReadStream(filePath).pipe(res);
      });
    },
    generateBundle() {
      if (this.environment.name !== "client") return;
      for (const fileName of ORT_RUNTIME_FILES) {
        const filePath = path.join(ortDistDir, fileName);
        if (!fs.existsSync(filePath)) continue;
        this.emitFile({
          type: "asset",
          fileName: `assets/ort-${ORT_VERSION}/${fileName}`,
          source: fs.readFileSync(filePath),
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
    ],
    environments: {
      ssr: {
        resolve: {
          noExternal: APP_SSR_NO_EXTERNAL,
        },
      },
    },
    define: {
      __MERIDIAN_RELEASE__: JSON.stringify(resolveReleaseId({ dev: command === "serve" })),
    },
    envDir: repoRoot,
    build: {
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
