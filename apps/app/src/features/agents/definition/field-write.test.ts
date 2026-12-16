// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serializeFrontmatter, splitFrontmatter } from "@meridian/markup/frontmatter";
import * as mars from "@meridian-flow/mars-schema";
import { describe, expect, it } from "vitest";
import type { PropertyChange } from "@/core/properties/yaml-write";
import type { DefinitionPath } from "./definition-reading";
import { applyTextSplice, fieldWrite } from "./field-write";

const agent = "agents/demo.md";
const archive = new URL(
  "../../../../../server/server/domains/packages/builtin/pack/creative-writing-skills.tar.gz",
  import.meta.url,
);
const fixtures = new URL("../fixtures/read/", import.meta.resolve("@meridian-flow/mars-schema"));

function fixture(name: string) {
  return readFileSync(new URL(`${name}/agent.md`, fixtures), "utf8");
}

function pack(path: DefinitionPath) {
  return execFileSync("tar", ["-xOf", fileURLToPath(archive), `tree/${path}`], {
    encoding: "utf8",
  });
}

const yamlOf = (text: string) =>
  splitFrontmatter(text).frontmatter?.text.replace(/\r?\n$/, "") ?? "";

function write(path: DefinitionPath, text: string, ...changes: PropertyChange[]) {
  const { frontmatter, body } = splitFrontmatter(text);
  if (!frontmatter) throw new Error("Missing Properties fixture");
  const replacements = fieldWrite(path, yamlOf(text), changes, mars);
  expect(replacements).not.toBeNull();
  if (!replacements) throw new Error("Could not apply field write");
  const yaml = replacements.reduce(
    (s, { from, to, insert }) => s.slice(0, from) + insert + s.slice(to),
    yamlOf(text),
  );
  const next = text.slice(0, frontmatter.to - frontmatter.text.length).startsWith("\uFEFF")
    ? `\uFEFF---\r\n${yaml}\r\n---${body ? `\r\n${body}` : ""}`
    : serializeFrontmatter(yaml) + (text[frontmatter.to - 1] === "\n" ? "\n" : "") + body;
  return { next, replacements, fields: Object.fromEntries(mars.read(path, next).frontmatter) };
}

describe("fieldWrite", () => {
  it("edits Mars's BOM fixture and preserves CRLF, fences and body", () => {
    const text = fixture("agent-bom").replaceAll("\n", "\r\n");
    const { next, replacements } = write(agent, text, {
      kind: "set",
      path: ["name"],
      value: "coders",
    });
    expect(next).toBe(text.replace("coder", "coders"));
    expect(replacements).toEqual([
      {
        from: yamlOf(text).indexOf("coder") + 5,
        to: yamlOf(text).indexOf("coder") + 5,
        insert: "s",
      },
    ]);
  });

  it("substitutes the whole emoji when a common high or low surrogate matches", () => {
    const text = fixture("agent-description").replace("writes", '"Hi 🙂!"');
    for (const emoji of ["🙃", "🚂"]) {
      const { replacements } = write(agent, text, {
        kind: "set",
        path: ["description"],
        value: `Hi ${emoji}!`,
      });
      const at = yamlOf(text).indexOf("🙂");
      expect(replacements).toEqual([{ from: at, to: at + 2, insert: emoji }]);
    }
  });

  it("moves a lone model into models as two disjoint replacements, leaving the middle unchanged", () => {
    const text = fixture("agent-model").replace(
      "model: gpt-6\n",
      "model: gpt-6\n# keep\nx-extra: true\n",
    );
    const { next, replacements } = write(
      agent,
      text,
      { kind: "remove", path: ["model"] },
      { kind: "set", path: ["models"], value: ["sonnet"] },
    );
    expect(replacements).toHaveLength(2);
    expect(next).toBe(
      text
        .replace("model: gpt-6\n", "")
        .replace("x-extra: true\n", "x-extra: true\nmodels:\n  - sonnet\n"),
    );
  });

  it("can append into an empty block without rewriting either fence", () => {
    expect(write(agent, "---\n---", { kind: "set", path: ["name"], value: "demo" }).next).toBe(
      "---\nname: demo\n---",
    );
  });

  it("does not normalize an unchanged value's spelling", () => {
    const text = fixture("agent-description").replace("writes", "'writes'");
    expect(
      fieldWrite(
        agent,
        yamlOf(text),
        [{ kind: "set", path: ["description"], value: "writes" }],
        mars,
      ),
    ).toEqual([]);
  });

  it("retries at the top-level key if the narrow result can't round-trip", () => {
    const text = "---\ntools:\n  read: allow\n---\nBody";
    const { next } = write(agent, text, { kind: "remove", path: ["tools", "read"] });
    expect(Object.fromEntries(mars.read(agent, next).frontmatter)).toEqual({ tools: {} });
  });

  it("creates a nested map for an empty key, keeping its comment", () => {
    const text = "---\ntools: # policy\n# next\nname: demo\n---\nBody";
    expect(write(agent, text, { kind: "set", path: ["tools", "read"], value: "deny" }).next).toBe(
      text.replace("# policy", "# policy\n  read: deny"),
    );
  });

  it("refuses invalid YAML and values that don't round-trip, even at the top-level key", () => {
    const change: readonly PropertyChange[] = [{ kind: "set", path: ["name"], value: "demo" }];
    for (const text of [fixture("agent-anchor"), "---\nname: [\n---"]) {
      expect(fieldWrite(agent, yamlOf(text), change, mars)).toBeNull();
    }
    expect(
      fieldWrite(
        agent,
        yamlOf(fixture("agent-description")),
        [{ kind: "set", path: ["metadata"], value: { ["__proto__"]: 1 } }],
        mars,
      ),
    ).toBeNull();
  });

  it("removes mode cleanly when set to undefined", () => {
    const path = "agents/muse.md";
    const text = pack(path);
    const { next, fields } = write(path, text, { kind: "remove", path: ["mode"] });
    expect(next).toBe(text.replace("mode: primary\n", ""));
    expect("mode" in fields).toBe(false);
    expect(mars.read(path, next).fields?.mode).toBeNull();
  });

  it("keeps muse's flow list, unknown keys and comments outside edited values", () => {
    const path = "agents/muse.md";
    const text = pack(path).replace(
      "mode: primary\n",
      "# role\nmode:   primary  # keep\nx-custom: {a: 1}\n",
    );
    const reading = mars.read(path, text);
    if (!reading.fields) throw new Error("Could not read muse.md");
    const { next, replacements, fields } = write(
      path,
      text,
      { kind: "set", path: ["mode"], value: "subagent" },
      { kind: "set", path: ["skills", "load"], value: [...reading.fields.skills.load, "012"] },
    );
    expect(next).toBe(
      text
        .replace("primary  # keep", "subagent  # keep")
        .replace("writing-staffing]", 'writing-staffing, "012"]'),
    );
    expect(replacements[0]?.insert).toBe(', "012"');
    expect(fields["x-custom"]).toEqual({ a: 1 });
  });

  it("sets critic's quoted rule and appends a missing rule inside its block map", () => {
    const path = "agents/critic.md";
    const text = pack(path);
    const { next } = write(
      path,
      text,
      { kind: "set", path: ["tools", "bash(git clean:*)"], value: "allow" },
      { kind: "set", path: ["tools", "web"], value: "deny" },
    );
    expect(next).toBe(
      text.replace("'bash(git clean:*)': deny\n", "'bash(git clean:*)': allow\n  web: deny\n"),
    );
  });

  it("copies only the changed keys of story-review's folded description and metadata", () => {
    const path = "skills/story-review/SKILL.md";
    const text = pack(path);
    const { next, fields } = write(
      path,
      text,
      { kind: "set", path: ["description"], value: "Review a draft.\nSecond line" },
      { kind: "set", path: ["model-invocable"], value: false },
    );
    expect(fields.description).toBe("Review a draft.\nSecond line");
    expect(next).toContain(
      'description: "Review a draft.\\nSecond line"\nmodel-invocable: false\nmetadata:\n  type: mode-shift',
    );
    expect(fields.metadata).toEqual({ type: "mode-shift" });
  });
});

describe("applyTextSplice", () => {
  it("rebases a user's replacement over remote changes on both sides", () => {
    expect(applyTextSplice("a blue bird", "a red bird", "Look: a blue bird sings.")).toBe(
      "Look: a red bird sings.",
    );
  });

  it("does not delete concurrent insertions within the user's deletion", () => {
    expect(applyTextSplice("ABCDEF", "AF", "ABC!DEF")).toBe("A!F");
  });

  it("preserves remote edits when updating a character next to emoji", () => {
    expect(applyTextSplice("🙂a", "🙃a", "⚡🙂ab")).toBe("⚡🙃ab");
  });
});
