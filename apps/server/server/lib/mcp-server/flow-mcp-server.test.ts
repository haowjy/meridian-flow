import { describe, expect, it } from "vitest";
import { formatMcpChatHandle, spaceShortId } from "./flow-mcp-server.js";

describe("spaceShortId and formatMcpChatHandle", () => {
  it("uses a 4-char lowercase hex prefix when unique", () => {
    const id = "A3F2-1234-4000-8000-000000000001";
    expect(spaceShortId(id, [id])).toBe("a3f2");
    expect(formatMcpChatHandle(id, "c14", [id])).toBe("a3f2:c14");
    expect(formatMcpChatHandle(id, "c14", [id, "9d01-0000-4000-8000-000000000002"])).toBe(
      "a3f2:c14",
    );
  });

  it("extends the prefix to the shortest unique length on collision", () => {
    const a = "a3f21000-0000-4000-8000-000000000001";
    const b = "a3f29000-0000-4000-8000-000000000002";
    expect(spaceShortId(a, [a, b])).toBe("a3f21");
    expect(spaceShortId(b, [a, b])).toBe("a3f29");
    expect(formatMcpChatHandle(a, "c1", [a, b])).toBe("a3f21:c1");
    expect(formatMcpChatHandle(b, "c1", [a, b])).toBe("a3f29:c1");

    const c = "a3f210a0-0000-4000-8000-000000000003";
    expect(formatMcpChatHandle(a, "c2", [a, b, c])).toBe("a3f2100:c2");
    expect(formatMcpChatHandle(c, "c2", [a, b, c])).toBe("a3f210a:c2");
  });
});
