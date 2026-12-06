import { sharedTest } from "../../tools/ci/vitest-shared";

export default {
  test: {
    ...sharedTest,
    environment: "node",
    isolate: false,
    include: ["src/**/*.test.ts"],
    exclude: [
      "src/**/*.bench.test.ts",
      ...(process.env.TREE_SEEDS === "0" ? ["src/property.test.ts"] : []),
    ],
  },
};
