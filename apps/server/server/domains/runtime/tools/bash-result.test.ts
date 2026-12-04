import { meridianErrorFromTool } from "@meridian/contracts/errors";
import type { JsonValue } from "@meridian/contracts/threads";
import { describe, expect, it } from "vitest";
import { renderBashResult } from "./bash-result.js";
import { invalidArgumentsResult } from "./invalid-arguments.js";

describe("renderBashResult", () => {
  it("renders a call that never ran as its error, not a crash", () => {
    const invalid = invalidArgumentsResult([{ path: "command", message: "Required" }]);
    expect(renderBashResult(invalid)).toContain("command");
    const stopped = meridianErrorFromTool("bash was stopped.") as unknown as JsonValue;
    expect(renderBashResult(stopped)).toBe("bash was stopped.");
  });

  it("renders output, exit code and the receipt of a run", () => {
    expect(
      renderBashResult({
        exitCode: 1,
        stdout: "a\n",
        stderr: "",
        files: [{ change: "moved", from: "kb/a", path: "kb/b", edit: "e1" }],
      }),
    ).toBe("a\nexit code 1\nMoved 1 file: kb/a → kb/b (e1).");
  });
});
