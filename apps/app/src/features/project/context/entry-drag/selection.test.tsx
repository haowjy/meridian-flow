import { act, useEffect } from "react";
import { expect, it, vi } from "vitest";
import { withReactRoot } from "@/test-support/react-dom-harness";
import { type DragEntry, entryKey, LIVE_VIEW } from "./entry";
import { EntrySelectionProvider, useEntrySelection, useEntrySelectionRow } from "./selection";

vi.mock("@/hooks/use-phone-shell", () => ({ usePhoneShell: () => false }));

function entry(id: string): DragEntry {
  return {
    ref: { kind: "file", id },
    name: id,
    kind: "document",
    view: LIVE_VIEW,
  };
}

function Row({ row }: { row: DragEntry }) {
  const { selection, selected, rowProps } = useEntrySelectionRow(row);
  return (
    <button
      type="button"
      id={row.ref.id}
      data-selected={selected}
      {...rowProps}
      onClick={(event) => selection?.click(row, event)}
    />
  );
}

function List({ rows }: { rows: DragEntry[] }) {
  const selection = useEntrySelection();
  const registerSource = selection.registerSource;
  useEffect(() => {
    const byKey = new Map(
      rows.map((row, index) => [entryKey(row.ref), { entry: row, active: index === 0 }]),
    );
    return registerSource({
      order: () => rows.map((row) => entryKey(row.ref)),
      entry: (key) => byKey.get(key) ?? null,
      grant: () => null,
      openKey: () => (rows[0] ? entryKey(rows[0].ref) : null),
    });
  }, [registerSource, rows]);
  return (
    <EntrySelectionProvider selection={selection}>
      <button
        type="button"
        id="moved"
        onClick={() => selection.replace([entryKey(rows[1]?.ref ?? entry("").ref)])}
      />
      {rows.map((row) => (
        <Row key={row.ref.id} row={row} />
      ))}
    </EntrySelectionProvider>
  );
}

async function click(id: string, ctrlKey = false) {
  await act(async () => {
    document
      .getElementById(id)
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true, ctrlKey }));
  });
}
const selected = (id: string) => document.getElementById(id)?.getAttribute("data-selected");

it("toggles rows in and out from the open row", async () => {
  await withReactRoot(<List rows={[entry("a"), entry("b")]} />, async () => {
    await click("b", true);
    expect([selected("a"), selected("b")]).toEqual(["true", "true"]);
    await click("a", true);
    expect([selected("a"), selected("b")]).toEqual(["false", "true"]);
    await click("b", true);
    expect([selected("a"), selected("b")]).toEqual(["false", "false"]);
  });
});

it("keeps a lone moved row as the selection, not the open row", async () => {
  await withReactRoot(<List rows={[entry("a"), entry("b"), entry("c")]} />, async () => {
    await click("moved");
    await click("c", true);
    expect([selected("a"), selected("b"), selected("c")]).toEqual(["false", "true", "true"]);
  });
});
