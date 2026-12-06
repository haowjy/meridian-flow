import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

const LOOP_DIR = import.meta.dirname;

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : productionFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

it("keeps the loop free of Node built-ins so it can run in a Durable Object", () => {
  const leaks = productionFiles(LOOP_DIR).flatMap((path) =>
    readFileSync(path, "utf8")
      .split("\n")
      .flatMap((line, index) =>
        /["']node:|\bBuffer\./.test(line)
          ? [`${relative(LOOP_DIR, path)}:${index + 1}: ${line.trim()}`]
          : [],
      ),
  );
  expect(leaks).toEqual([]);
});
