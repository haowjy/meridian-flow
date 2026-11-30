import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { resolveReleaseId } from "../../tools/release/release-id.mjs";

export default defineConfig(({ command }) => ({
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT) || 3000,
    strictPort: true,
    allowedHosts: [".localhost", ".ts.net"],
  },
  define: {
    __MERIDIAN_RELEASE__: JSON.stringify(resolveReleaseId({ dev: command === "serve" })),
    "import.meta.env.MERIDIAN_APP_ORIGIN": JSON.stringify(process.env.MERIDIAN_APP_ORIGIN ?? ""),
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    tailwindcss(),
    tanstackStart({
      srcDirectory: "src",
      prerender: { enabled: true, autoSubfolderIndex: false, crawlLinks: false },
    }),
    viteReact(),
  ],
}));
