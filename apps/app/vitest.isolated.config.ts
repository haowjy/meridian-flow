import { fileURLToPath } from "node:url";
import { lingui } from "@lingui/vite-plugin";
import { defineConfig } from "vitest/config";
import { sharedTest } from "../../tools/ci/vitest-shared";
import { asVitestGlob, mockedAppTests } from "./vitest.mocked-files";

export default defineConfig({
  plugins: [lingui({ configPath: fileURLToPath(new URL("./lingui.config.ts", import.meta.url)) })],
  define: { __MERIDIAN_RELEASE__: JSON.stringify("test") },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    ...sharedTest,
    name: "@meridian/app-isolated",
    isolate: true,
    include: mockedAppTests.map(asVitestGlob),
    setupFiles: ["./vitest.setup.ts"],
    // Node 25+'s global localStorage shadows jsdom's; disable it with --no-experimental-webstorage
    execArgv: ["--no-experimental-webstorage"],
  },
});
