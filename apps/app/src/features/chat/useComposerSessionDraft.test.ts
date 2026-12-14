// @vitest-environment jsdom
import type { JSONContent } from "@tiptap/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  composerReferenceContent,
  plainComposerDoc,
  referencedDocumentIds,
  serializeComposerDraft,
} from "@/client/chat-submissions/composer-document";
import { ComposerSessionDraft } from "@/client/chat-submissions/composer-drafts";
import { uploads } from "@/core/uploads/upload-store";
import { useComposerSessionDraft } from "./useComposerSessionDraft";

const account = "01900000-0000-7000-8000-000000000002";
const scope = { kind: "chat", id: "chat-1" } as const;
function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}
function change(text: string, revision?: number) {
  const { draft } = serializeComposerDraft(plainComposerDoc(text));
  return {
    hasContent: text.trim().length > 0,
    snapshot: revision === undefined ? draft : { ...draft, revision },
  };
}
afterEach(() => vi.useRealTimers());

describe("session composer drafts", () => {
  it("restores an existing v2 draft without Edit receipts and drops v1 drafts", () => {
    const tab = storage();
    const key = `meridian:composer-draft:v2:${JSON.stringify([account, scope.kind, scope.id])}`;
    tab.setItem(
      key,
      JSON.stringify({
        version: 1,
        accountId: account,
        scope: JSON.stringify([scope.kind, scope.id]),
        payload: change("Stale v1 draft").snapshot,
      }),
    );
    expect(new ComposerSessionDraft(account, scope, () => tab).initialDraft).toBeNull();

    tab.setItem(
      key,
      JSON.stringify({
        version: 2,
        accountId: account,
        scope: JSON.stringify([scope.kind, scope.id]),
        payload: change("Unsent words before deploy").snapshot,
      }),
    );
    const owner = new ComposerSessionDraft(account, scope, () => tab);
    expect(owner.initialDraft?.doc).toEqual(plainComposerDoc("Unsent words before deploy"));
    expect(owner.hasReceived("old-record")).toBe(false);
  });

  it("debounces writes, flushes the latest structured snapshot, and isolates accounts, destinations and tabs", () => {
    vi.useFakeTimers();
    const tab = storage();
    const owner = new ComposerSessionDraft(account, scope, () => tab);
    const write = vi.spyOn(tab, "setItem");
    owner.updateDraft(change("old"));
    const doc = plainComposerDoc("Compare ");
    doc.content?.[0]?.content?.push(
      composerReferenceContent({
        kind: "document",
        documentId: "01900000-0000-7000-8000-000000000001",
        uri: "manuscript/chapter.md",
        label: "chapter.md",
      }),
    );
    const submitted = serializeComposerDraft(doc, 7);
    owner.updateDraft({ hasContent: true, snapshot: submitted.draft });
    expect(write).not.toHaveBeenCalled();
    owner.flush();
    expect(write).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300);
    expect(write).toHaveBeenCalledTimes(1);
    const restored = new ComposerSessionDraft(account, scope, () => tab).initialDraft;
    if (!restored) throw new Error("Draft was not restored");
    expect(serializeComposerDraft(restored.doc).references).toEqual(submitted.references);
    expect(serializeComposerDraft(restored.doc).text).toBe(submitted.text);
    expect(JSON.stringify(restored)).not.toContain("composerUpload");
    expect(new ComposerSessionDraft("other", scope, () => tab).initialDraft).toBeNull();
    expect(
      new ComposerSessionDraft(account, { kind: "new-chat", id: scope.id }, () => tab).initialDraft,
    ).toBeNull();
    expect(new ComposerSessionDraft(account, scope, () => storage()).initialDraft).toBeNull();
  });

  it("cancels a queued draft write on journal hand-off, but preserves later writing and rejects foreign or malformed payloads", () => {
    vi.useFakeTimers();
    const tab = storage();
    const owner = new ComposerSessionDraft(account, scope, () => tab);
    owner.updateDraft(change("sent"));
    owner.handoff();
    vi.runAllTimers();
    expect(new ComposerSessionDraft(account, scope, () => tab).initialDraft).toBeNull();
    owner.updateDraft(change("later"));
    vi.runAllTimers();
    expect(new ComposerSessionDraft(account, scope, () => tab).initialDraft?.doc).toEqual(
      plainComposerDoc("later"),
    );
    tab.setItem(
      owner.key,
      JSON.stringify({ version: 1, accountId: "foreign", draft: change("foreign").snapshot }),
    );
    expect(new ComposerSessionDraft(account, scope, () => tab).initialDraft).toBeNull();
    tab.setItem(
      owner.key,
      JSON.stringify({
        version: 1,
        accountId: account,
        scope: JSON.stringify([scope.kind, scope.id]),
        payload: {
          ...change("bad").snapshot,
          doc: { type: "doc", content: [{ type: "composerReference" }] },
        },
      }),
    );
    expect(new ComposerSessionDraft(account, scope, () => tab).initialDraft).toBeNull();
  });

  it("keeps authoring and hand-off usable when sessionStorage access throws", () => {
    const owner = new ComposerSessionDraft(account, scope, () => {
      throw new Error("denied");
    });
    expect(owner.initialDraft).toBeNull();
    expect(() => {
      owner.updateDraft(change("words"));
      owner.flush();
      owner.handoff();
    }).not.toThrow();
  });
});

it("hands the latest words between pane mounts before a debounced write or effect cleanup", async () => {
  vi.useFakeTimers();
  const actGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = actGlobal.IS_REACT_ACT_ENVIRONMENT;
  actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  let owner: ReturnType<typeof useComposerSessionDraft> | undefined;
  let restoredAtRender: string | null = null;
  function Pane() {
    owner = useComposerSessionDraft(account, { kind: "chat", id: "pane-handoff" });
    const snapshot = owner.normalDraft;
    restoredAtRender = snapshot ? serializeComposerDraft(snapshot.doc).text : null;
    return null;
  }
  try {
    await act(() => root.render(createElement(Pane, { key: "center" })));
    owner?.updateDraft(change("Just typed"));
    await act(() => root.render(createElement(Pane, { key: "dock" })));
    expect(restoredAtRender).toBe("Just typed");
  } finally {
    await act(() => root.unmount());
    actGlobal.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

function draftText(
  snapshot: { doc: Parameters<typeof serializeComposerDraft>[0] } | null,
): string | null {
  return snapshot ? serializeComposerDraft(snapshot.doc).text : null;
}

describe("edit session draft isolation and recovery", () => {
  it("keeps normal unsent text separate across Edit, Send, rejected-edit recovery, Cancel, and hand-back", () => {
    const scope = { kind: "chat" as const, id: "edit-isolation" };
    const draft = new ComposerSessionDraft(account, scope);
    const target = { kind: "message" as const, turnId: "u2", preview: "Original u2" };

    // 1. Writer types normal unsent text.
    draft.updateDraft(change("Normal draft", 1));
    draft.flush();
    expect(draftText(draft.initialDraft)).toBe("Normal draft");

    // 2. Enter Edit mode on u2 and edit to "Edited v2".
    expect(draft.startEdit(target, change("Original u2", 0).snapshot)).toBe(true);
    expect(draft.editSession?.target).toEqual(target);
    const editRev = draft.editDraft?.revision ?? 0;
    draft.updateEditDraft(change("Edited v2", editRev + 1));
    draft.flush();
    expect(draftText(draft.initialDraft)).toBe("Normal draft");
    expect(draftText(draft.editDraft)).toBe("Edited v2");

    // 3. Submit edit -> exits Edit mode, normal draft untouched.
    const submittedEdit = draft.editDraft;
    if (!submittedEdit) throw new Error("Expected edit draft");
    draft.handoffSubmitted(submittedEdit, { isEdit: true });
    expect(draft.editSession).toBeNull();
    expect(draftText(draft.initialDraft)).toBe("Normal draft");
    expect(draft.editDraft).toBeNull();

    // 4. Edit is rejected; clicking Edit on failed card calls recoverEdit -> only edit draft loads.
    expect(draft.recoverEdit(target, submittedEdit, "rec-edit-1")).toBe(true);
    expect(draft.editSession?.target).toEqual(target);
    expect(draftText(draft.editDraft)).toBe("Edited v2");
    expect(draftText(draft.initialDraft)).toBe("Normal draft");

    // 5. Hand-back arriving while in Edit mode lands in normal draft (updating bottom composer) without disturbing edit draft.
    const seqBeforeHandBack = draft.externalChange().seq;
    const editSeqBeforeHandBack = draft.editExternalChange().seq;
    expect(draft.receiveHandBack("hb-1", plainComposerDoc("Handed back") as never)).toBe(true);
    expect(draft.externalChange().seq).toBe(seqBeforeHandBack + 1);
    expect(draft.editExternalChange().seq).toBe(editSeqBeforeHandBack);
    expect(draftText(draft.editDraft)).toBe("Edited v2");
    expect(draftText(draft.initialDraft)).toBe("Handed back\n\nNormal draft");

    // 6. Cancel closes edit without disturbing normal draft; sending recovered edit sends only edit text.
    const seqBeforeCancel = draft.externalChange().seq;
    expect(draft.exitEdit()).toBe(true);
    expect(draft.editSession).toBeNull();
    expect(draft.externalChange().seq).toBe(seqBeforeCancel);
    expect(draftText(draft.initialDraft)).toBe("Handed back\n\nNormal draft");

    // Re-enter recovered edit (new record) and Send -> normal draft stays intact.
    expect(draft.recoverEdit(target, submittedEdit, "rec-edit-2")).toBe(true);
    const resendSnap = draft.editDraft;
    if (!resendSnap) throw new Error("Expected recovered edit draft");
    expect(draftText(resendSnap)).toBe("Edited v2");
    draft.handoffSubmitted(resendSnap, { isEdit: true });
    expect(draft.editSession).toBeNull();
    expect(draftText(draft.initialDraft)).toBe("Handed back\n\nNormal draft");
  });

  it("clears the normal draft from sessionStorage when sent immediately after Cancel", () => {
    const scope = { kind: "chat" as const, id: "cancel-then-send" };
    const draft = new ComposerSessionDraft(account, scope);
    draft.updateDraft(change("Normal draft", 1));
    draft.flush();

    draft.startEdit(
      { kind: "message", turnId: "u2", preview: "Original u2" },
      change("Original u2", 0).snapshot,
    );
    draft.exitEdit();

    // Immediately submit the normal draft without further typing.
    const restored = draft.initialDraft;
    if (!restored) throw new Error("Expected normal draft");
    expect(draftText(restored)).toBe("Normal draft");
    draft.handoffSubmitted(restored);
    expect(draft.initialDraft).toBeNull();

    // Reloading from sessionStorage does not resurrect the sent normal draft.
    const reloaded = new ComposerSessionDraft(account, scope);
    expect(reloaded.initialDraft).toBeNull();
    expect(reloaded.editSession).toBeNull();
  });

  it("survives reload between recoverEdit and journal retirement without duplicating or losing either draft", () => {
    const scope = { kind: "chat" as const, id: "crash-recover-edit" };
    const draft = new ComposerSessionDraft(account, scope);
    const target = { kind: "message" as const, turnId: "u2", preview: "Original u2" };

    draft.updateDraft(change("Normal draft", 1));
    draft.flush();
    expect(draft.recoverEdit(target, change("Rejected edit", 3).snapshot, "rec-crash-1")).toBe(
      true,
    );

    // Simulate tab reload before journal entry is retired.
    const reloaded = new ComposerSessionDraft(account, scope);
    expect(reloaded.hasReceived("rec-crash-1")).toBe(true);
    expect(reloaded.editSession?.target).toEqual(target);
    expect(draftText(reloaded.editDraft)).toBe("Rejected edit");
    expect(draftText(reloaded.initialDraft)).toBe("Normal draft");

    // Idempotent retry of recoverEdit does not duplicate or alter either slot.
    expect(reloaded.recoverEdit(target, change("Rejected edit", 3).snapshot, "rec-crash-1")).toBe(
      true,
    );
    expect(draftText(reloaded.editDraft)).toBe("Rejected edit");
    expect(draftText(reloaded.initialDraft)).toBe("Normal draft");
  });

  it("prepends typed edit changes to the normal draft when an edit closes without Cancel or Send", () => {
    const scope = { kind: "chat" as const, id: "preserve-edit-changes" };
    const draft = new ComposerSessionDraft(account, scope);
    const targetA = { kind: "message" as const, turnId: "u1", preview: "Original A" };
    const targetB = { kind: "message" as const, turnId: "u2", preview: "Original B" };

    draft.updateDraft(change("Normal draft", 1));
    draft.flush();

    // Unchanged edit closing because target left does not prepend anything.
    expect(draft.startEdit(targetA, change("Original A", 0).snapshot)).toBe(true);
    expect(draft.exitEdit({ preserveChanges: true })).toBe(true);
    expect(draft.editSession).toBeNull();
    expect(draftText(draft.initialDraft)).toBe("Normal draft");

    // Modified edit closing because target left (even across reload) prepends atop normal draft.
    expect(draft.startEdit(targetA, change("Original A", 0).snapshot)).toBe(true);
    const revA = draft.editDraft?.revision ?? 0;
    draft.updateEditDraft(change("Changed A", revA + 1));
    draft.flush();
    const reloaded = new ComposerSessionDraft(account, scope);
    expect(reloaded.exitEdit({ preserveChanges: true })).toBe(true);
    expect(reloaded.editSession).toBeNull();
    expect(draftText(reloaded.initialDraft)).toBe("Changed A\n\nNormal draft");
    expect(reloaded.editDraft).toBeNull();

    // Starting Edit on B while A has typed changes prepends A's changes atop normal draft.
    expect(reloaded.startEdit(targetA, change("Original A", 0).snapshot)).toBe(true);
    const revA2 = reloaded.editDraft?.revision ?? 0;
    reloaded.updateEditDraft(change("Second change A", revA2 + 1));
    expect(reloaded.startEdit(targetB, change("Original B", 0).snapshot)).toBe(true);
    expect(reloaded.editSession?.target).toEqual(targetB);
    expect(draftText(reloaded.editDraft)).toBe("Original B");
    expect(draftText(reloaded.initialDraft)).toBe("Second change A\n\nChanged A\n\nNormal draft");

    // Recovering a rejected edit whose target is gone while B has typed changes preserves both.
    const revB = reloaded.editDraft?.revision ?? 0;
    reloaded.updateEditDraft(change("Changed B", revB + 1));
    expect(reloaded.recoverEdit(null, change("Rejected C", 0).snapshot, "rec-gone-1")).toBe(true);
    expect(reloaded.editSession).toBeNull();
    expect(draftText(reloaded.initialDraft)).toBe(
      "Rejected C\n\nChanged B\n\nSecond change A\n\nChanged A\n\nNormal draft",
    );
  });

  it("keeps cross-slot uploads alive when bottom and inline composers run together and discards sent-only uploads", () => {
    vi.useFakeTimers();
    const normalHolder = "normal-composer-holder";
    const editHolder = "edit-composer-holder";
    const draft = new ComposerSessionDraft(account, { kind: "chat", id: "upload-slots" }, () =>
      storage(),
    );
    const uploadDoc = (text: string, ids: string[]) => ({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            ...(text ? [{ type: "text", text }] : []),
            ...ids.map((id) =>
              composerReferenceContent({
                kind: "document",
                documentId: id,
                uri: `.meridian/uploads/${id}.txt`,
                label: `${id}.txt`,
              }),
            ),
          ],
        },
      ],
    });
    const uploadChange = (text: string, ids: string[], revision: number) => ({
      hasContent: true,
      snapshot: serializeComposerDraft(uploadDoc(text, ids), revision).draft,
    });

    let normalDoc: JSONContent = uploadDoc("Normal with files ", ["u-normal", "u-failed"]);
    let editDoc: JSONContent = plainComposerDoc("");
    const normalVisibleWatch = uploads.watch(normalHolder, () => referencedDocumentIds(normalDoc));
    const normalHiddenWatch = uploads.watch(
      normalHolder,
      draft.normalUploadSlots.hiddenDocumentIds,
    );
    const editVisibleWatch = uploads.watch(editHolder, () => referencedDocumentIds(editDoc));
    const editHiddenWatch = uploads.watch(editHolder, draft.editUploadSlots.hiddenDocumentIds);
    const unsubNormal = draft.normalUploadSlots.subscribe(normalHiddenWatch.changed);
    const unsubEdit = draft.editUploadSlots.subscribe(editHiddenWatch.changed);
    const signals = new Map<string, AbortSignal>();
    const startUpload = (id: string, holder: string) =>
      uploads.begin(
        id,
        holder,
        (signal) =>
          new Promise(() => {
            signals.set(id, signal);
          }),
      );

    try {
      // Normal draft holds an in-flight upload and a failed upload.
      draft.updateDraft(uploadChange("Normal with files ", ["u-normal", "u-failed"], 1));
      startUpload("u-normal", normalHolder);
      uploads.refuse("u-failed", normalHolder, "Upload failed");
      normalVisibleWatch.changed();

      // Open Edit on an earlier message -> inline composer mounts alongside bottom composer.
      const target = { kind: "message" as const, turnId: "u2", preview: "Original u2" };
      expect(draft.startEdit(target, change("Original u2", 0).snapshot)).toBe(true);
      editDoc = draft.editDraft?.doc ?? plainComposerDoc("");
      editVisibleWatch.changed();

      // Advance past GRACE_MS (10 s): normal-slot uploads stay alive and unaborted.
      vi.advanceTimersByTime(15_000);
      expect(uploads.read("u-normal")).toEqual({ kind: "uploading", percent: null });
      expect(signals.get("u-normal")?.aborted).toBe(false);
      expect(uploads.read("u-failed")?.kind).toBe("failed");

      // Attach a file in the inline edit composer, then send the edit while normal uploads remain.
      const editRev = (draft.editDraft?.revision ?? 0) + 1;
      const editWithUpload = uploadChange("Edited with file ", ["u-edit"], editRev);
      draft.updateEditDraft(editWithUpload);
      editDoc = editWithUpload.snapshot.doc;
      startUpload("u-edit", editHolder);
      editVisibleWatch.changed();

      const envelope = serializeComposerDraft(
        editWithUpload.snapshot.doc,
        editWithUpload.snapshot.revision,
        editWithUpload.snapshot.selection,
      );
      draft.handoffSubmitted(envelope.draft, { isEdit: true });
      draft.editUploadSlots.discardSentUploads(editHolder, envelope.draft.doc);

      // Sent edit's upload is discarded; normal draft's uploading & failed entries survive.
      expect(uploads.read("u-edit")).toBeNull();
      expect(signals.get("u-edit")?.aborted).toBe(true);
      expect(uploads.read("u-normal")).toEqual({ kind: "uploading", percent: null });
      expect(signals.get("u-normal")?.aborted).toBe(false);
      expect(uploads.read("u-failed")?.kind).toBe("failed");

      // Removing u-normal from the normal draft still aborts after 10 s.
      normalDoc = plainComposerDoc("Cleared");
      draft.updateDraft(change("Cleared", (draft.initialDraft?.revision ?? 0) + 1));
      normalVisibleWatch.changed();
      editHiddenWatch.changed();
      vi.advanceTimersByTime(10_000);
      expect(uploads.read("u-normal")?.kind).toBe("failed");
      expect(signals.get("u-normal")?.aborted).toBe(true);
    } finally {
      unsubNormal();
      unsubEdit();
      normalVisibleWatch.release();
      normalHiddenWatch.release();
      editVisibleWatch.release();
      editHiddenWatch.release();
      uploads.discardHeld(normalHolder);
      uploads.discardHeld(editHolder);
    }
  });
});
