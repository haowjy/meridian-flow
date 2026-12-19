import { describe, expect, it } from "vitest";
import {
  normalEntryName,
  validateContextEntryName,
  validateContextEntryPath,
} from "./context-entry-validation.js";

describe("normalEntryName", () => {
  it.each([
    ["Arc 1: The Last Crossing", "Arc 1: The Last Crossing"],
    ["1/2", "1∕2"],
    ["@notes", "＠notes"],
    ["~b7", "～b7"],
    ["Kael~b21c", "Kael～b21c"],
    ["Kael~b21", "Kael~b21"],
    ["Kael@live", "Kael＠live"],
    ["Kael@DRAFT", "Kael＠DRAFT"],
    ["Kael@w5", "Kael＠w5"],
    ["Kael@c12", "Kael＠c12"],
    ["Kael@b7", "Kael＠b7"],
    ["Kael@x7", "Kael@x7"],
    ["Kael@w", "Kael@w"],
    ["anna@example.com", "anna@example.com"],
    ["Kael~B21C", "Kael～B21C"],
    ["Kael~b21c.md", "Kael~b21c.md"],
    ["..", "．．"],
    ["a\tb", "a b"],
    ["  ", "Untitled"],
    ["notes.md", "notes.md"],
    ["a: b?.csv", "a: b?.csv"],
  ] as const)("%j -> %j", (typed, name) => {
    expect(normalEntryName(typed)).toBe(name);
  });

  it("cuts at a character boundary and is idempotent", () => {
    const long = "😀".repeat(200);
    const name = normalEntryName(long);
    expect(name.length).toBeLessThanOrEqual(255);
    expect([...name].every((char) => char === "😀")).toBe(true);
    expect(normalEntryName(name)).toBe(name);
  });
});

describe("context entry paths", () => {
  it("normalises each segment and keeps ':'", () => {
    expect(validateContextEntryPath("Act 1: X/@y")).toEqual({ ok: true, value: "Act 1: X/＠y" });
    expect(validateContextEntryName("a:b")).toEqual({ ok: true, value: "a:b" });
  });

  it.each([
    ["Act 2//Chapter 3", "path/empty-segment"],
    ["Act/", "path/trailing-separator"],
  ])("rejects %j with %s", (raw, reason) => {
    expect(validateContextEntryPath(raw)).toMatchObject({ ok: false, reason });
  });
});
