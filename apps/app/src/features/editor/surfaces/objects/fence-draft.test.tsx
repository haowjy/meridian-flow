// @vitest-environment jsdom

import type { DocumentId } from "@meridian/contracts/runtime";
import { encodeChanges, encodeEnvelope } from "@meridian/document-model";
import { importRemoteUpdate } from "@meridian/loro-prosemirror";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import { Editor } from "@tiptap/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { holdNode, type NodeHold } from "@/core/editor/anchors";
import { createStandaloneEditorExtensions } from "@/core/editor/config";
import { DocumentSession } from "@/core/editor/document-session";
import { LoroSyncExtension } from "@/core/editor/extensions/loro-sync";
import { useFenceDraft } from "./fence-draft";

function Source({ editor, hold }: { editor: Editor; hold: NodeHold }) {
  const { value, onChange, area } = useFenceDraft(editor, hold);
  return <textarea ref={area} value={value} onChange={(event) => onChange(event.target.value)} />;
}

it("keeps the diagram source caret on the same text through a peer's two-place edit", async () => {
  const room = { kind: "live", documentId: "diagram" as DocumentId } as const;
  const local = new DocumentSession({ room, persistence: { kind: "none" } });
  const peer = new DocumentSession({ room, persistence: { kind: "none" } });
  const schema = buildDocumentSchema();
  const before = schema.node("paragraph", { id: "before" }, schema.text("Before"));
  const source = "graph TD\nA --> B";
  const diagram = schema.node(
    "code_block",
    { id: "diagram", language: "mermaid" },
    schema.text(source),
  );
  const initial = schema.node("doc", null, [before, diagram]);
  const mount = (session: DocumentSession, publish = session.publish.bind(session)) =>
    new Editor({
      content: initial.toJSON(),
      extensions: [
        ...createStandaloneEditorExtensions(),
        LoroSyncExtension.configure({
          copy: { docs: session.docs, publish },
          history: session.history,
        }),
      ],
    });
  const host = document.createElement("div");
  document.body.append(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(host);
  let localEditor: Editor | undefined;
  let peerEditor: Editor | undefined;
  try {
    local.writeDocument(initial);
    importRemoteUpdate(peer.docs, encodeEnvelope(local.docs.snapshots()), () => {}, false);
    localEditor = mount(local);

    const hold = holdNode(localEditor.state, before.nodeSize);
    if (!hold) throw new Error("Diagram is not mounted");
    const editor = localEditor;
    await act(async () => root.render(<Source editor={editor} hold={hold} />));
    const area = host.querySelector("textarea");
    if (!area) throw new Error("Diagram source did not open");
    area.focus();
    const caret = source.indexOf(" --> ");
    area.setSelectionRange(caret, caret);
    document.dispatchEvent(new Event("selectionchange"));

    peerEditor = mount(peer, (changes) =>
      importRemoteUpdate(local.docs, encodeChanges(changes), () => {}, true),
    );
    const diagramStart = before.nodeSize + 1;
    const inserted = "C --> D\n";
    const remote = peerEditor.state.tr
      .insertText(inserted, diagramStart + source.indexOf("A"))
      .insertText("More ", 1);
    const writer = peerEditor;
    await act(async () => writer.view.dispatch(remote));

    expect(editor.state.doc.firstChild?.textContent).toBe("More Before");
    expect(area.value).toBe("graph TD\nC --> D\nA --> B");
    expect([area.selectionStart, area.selectionEnd]).toEqual([
      caret + inserted.length,
      caret + inserted.length,
    ]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    peerEditor?.destroy();
    localEditor?.destroy();
    await Promise.all([peer.destroy(), local.destroy()]);
    vi.unstubAllGlobals();
  }
});
