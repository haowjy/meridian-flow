import type { Tool } from "@meridian-flow/runtime/gateway";
import { expect, it } from "vitest";
import { teachToolName } from "./wrong-call.js";

const tools = (...names: string[]) =>
  names.map((name) => ({ type: "function", name, description: "", inputSchema: {} }) as Tool);

it("points a shell call at bash only when bash is advertised", () => {
  expect(teachToolName('No "shell" tool.', "shell", tools("read", "bash"))).toBe(
    'No "shell" tool. Use "bash" instead. Advertised tools: read, bash.',
  );
  expect(teachToolName('No "shell" tool.', "shell", tools("read"))).toBe(
    'No "shell" tool. There is no shell here. Advertised tools: read.',
  );
  expect(teachToolName('No "bash" tool.', "bash", tools("read"))).toBe(
    'No "bash" tool. There is no shell here. Advertised tools: read.',
  );
});
