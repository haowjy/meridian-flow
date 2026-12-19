import { describe, expect, it } from "vitest";
import {
  parseProjectAddress,
  projectAddressHref,
  withoutDraft,
  withoutReview,
} from "./project-address";
import { createSpaceKeyRecord, spaceKeys } from "./space-keys";

const PID = "550e8400-e29b-41d4-a716-446655440000";
const P = `/spaces/${PID}`;
const WORK = "123e4567-e89b-42d3-a456-426614174000";
const ROOT = "323e4567-e89b-42d3-a456-426614174000";

const keys = spaceKeys(createSpaceKeyRecord(), null);

function parse(href: string) {
  const cut = href.indexOf("?");
  return cut < 0
    ? parseProjectAddress(href, "", keys)
    : parseProjectAddress(href.slice(0, cut), href.slice(cut), keys);
}

describe("readable project addresses", () => {
  it("round trips a stable change only inside a review address", () => {
    const href = `${P}/editor/space/manuscript/chapter.md?item=draft-one&review=live&change=class%3Apart%2Ftwo`;
    const parsed = parse(href);
    expect(parsed).toMatchObject({ kind: "valid", href, address: { changeId: "class:part/two" } });
    if (parsed.kind !== "valid") throw new Error(parsed.reason);
    expect(projectAddressHref(parsed.address, keys)).toBe(href);
    expect(
      parse(`${P}/editor/space/manuscript/chapter.md?item=draft-one&change=gone`),
    ).toMatchObject({
      href: `${P}/editor/space/manuscript/chapter.md?item=draft-one`,
    });
    expect(parse(`${P}/editor/space/manuscript/chapter.md?review=live`)).toMatchObject({
      href: `${P}/editor/space/manuscript/chapter.md`,
    });
    expect(parse(`${href}&change=other`)).toMatchObject({
      kind: "invalid",
      reason: "duplicate:change",
    });
  });

  it.each([
    [`${P}/editor/space/manuscript/literal%252F.md`, { kind: "document" }],
    [
      `${P}/editor/scratch/notes.md?owner=lineage%3A${ROOT}`,
      { kind: "document", scheme: "scratch" },
    ],
    [`${P}/editor/scratch/notes.md?owner=work%3A${WORK}`, { kind: "document", scheme: "scratch" }],
  ])("round trips %s", (href, destination) => {
    const parsed = parse(href);
    if (parsed.kind !== "valid") throw new Error(parsed.reason);
    expect(parsed.address.destination).toMatchObject(destination);
    expect(parsed.href).toBe(href);
    expect(projectAddressHref(parsed.address, keys)).toBe(href);
  });

  it.each([
    `${P}/editor/nope/leaf.md`,
    `${P}/editor/space/manuscript/a%2Fb.md`,
    `${P}/editor/space/manuscript/..`,
    `${P}/editor/scratch/notes.md?owner=lineage%3Afight-scene`,
    `${P}/works`,
    `${P}/works/${WORK}`,
    `${P}/editor/browse/scratch`,
    `${P}/editor/scratch/notes.md?work=${WORK}`,
  ])("rejects %s", (href) => {
    expect(parse(href).kind).toBe("invalid");
  });

  it.each([
    ["space/.agents", "space"],
    ["agents", "space"],
    ["home/.agents", "home"],
  ])("canonicalizes old Agent editor URLs without a draft pin (%s)", (legacy, scheme) => {
    expect(parse(`${P}/editor/${legacy}/agents/critic.md?item=draft-one`)).toEqual({
      kind: "valid",
      address: {
        projectId: PID,
        destination: { kind: "document", scheme, path: ".mars/agents/critic.md" },
      },
      href: `${P}/editor/${scheme}/.mars/agents/critic.md`,
    });
  });

  it("a Scratch document requires its owner", () => {
    expect(parse(`${P}/editor/scratch/notes.md`)).toMatchObject({
      kind: "invalid",
      reason: "owner",
    });
  });

  it("a draft item names its draft, so an owner is dropped where it names nothing", () => {
    expect(parse(`${P}/editor/space/manuscript/chapter.md?item=draft-one`)).toMatchObject({
      kind: "valid",
      address: { itemKey: "draft-one" },
    });
    expect(
      parse(`${P}/editor/space/manuscript/chapter.md?owner=work%3A${WORK}&item=draft-one`),
    ).toMatchObject({
      kind: "valid",
      href: `${P}/editor/space/manuscript/chapter.md?item=draft-one`,
    });
    expect(parse(`${P}/editor/space/manuscript/chapter.md?owner=${WORK}`)).toMatchObject({
      kind: "valid",
      href: `${P}/editor/space/manuscript/chapter.md`,
    });
  });

  it("round trips review identity only on an Editor document", () => {
    const href = `${P}/editor/space/manuscript/chapter.md?item=draft%2Fone`;
    expect(
      parse(
        href.replace("/spaces/", "/p/").replace("/editor/space/manuscript/", "/editor/manuscript/"),
      ),
    ).toMatchObject({
      kind: "valid",
      href,
      address: { itemKey: "draft/one" },
    });
    const editor = parse(`${P}/editor?item=draft-one`);
    expect(editor).toMatchObject({ kind: "valid", href: `${P}/editor` });
    if (editor.kind !== "valid") throw new Error(editor.reason);
    expect(editor.address).not.toHaveProperty("itemKey");
    expect(parse(`${P}/chats?item=draft-one`)).toMatchObject({ href: `${P}/chats` });
    expect(parse(`${P}/editor/space/manuscript/chapter.md?item=a&item=b`)).toMatchObject({
      kind: "invalid",
      reason: "duplicate:item",
    });
  });

  it("closing a review keeps the draft, and leaving the draft keeps a Scratch document's owner", () => {
    const review = parse(
      `${P}/editor/space/manuscript/chapter.md?item=draft-one&review=live&change=c1`,
    );
    const scratch = parse(`${P}/editor/scratch/notes.md?owner=work%3A${WORK}&item=draft-one`);
    if (review.kind !== "valid" || scratch.kind !== "valid") throw new Error("fixture");
    expect(projectAddressHref(withoutReview(review.address), keys)).toBe(
      `${P}/editor/space/manuscript/chapter.md?item=draft-one`,
    );
    expect(projectAddressHref(withoutDraft(scratch.address), keys)).toBe(
      `${P}/editor/scratch/notes.md?owner=work%3A${WORK}`,
    );
  });

  it.each([`?owner=work%3A${WORK}&owner=`, "?unknown=%FE"])(
    "rejects raw query ambiguity %s",
    (search) => {
      expect(parseProjectAddress(`${P}/editor`, search, keys).kind).toBe("invalid");
    },
  );
});
