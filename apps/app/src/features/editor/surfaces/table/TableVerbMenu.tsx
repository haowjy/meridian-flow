import type { Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import {
  AlignCenter,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignLeft,
  AlignRight,
  ArrowDownFromLine,
  ArrowLeftFromLine,
  ArrowRightFromLine,
  ArrowUpFromLine,
  Columns3,
  MoveDown,
  MoveLeft,
  MoveRight,
  MoveUp,
  PanelTop,
  Rows3,
  Ruler,
  TableCellsMerge,
  TableCellsSplit,
  Table as TableIcon,
  Trash2,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  EditorMenuCheckboxItem,
  EditorMenuItem,
  EditorMenuLabel,
  EditorMenuRadioGroup,
  EditorMenuRadioItem,
  EditorMenuSeparator,
  EditorMenuSub,
  EditorMenuSubContent,
  EditorMenuSubTrigger,
} from "../../chrome";
import {
  isFirstRowSelected,
  runTableVerbOn,
  selectedColumnAlignment,
  selectedTablePlacement,
  type TableAlignment,
  type TableMenuTarget,
  type TablePlacement,
  type TableVerbId,
  type TableVerbStates,
  tableTargetState,
  tableVerbStates,
} from "./table-commands";
import { tableBlockedMessage, tableChromeCopy, tableVerbLabel } from "./table-copy";

export type RunTableVerb = (id: TableVerbId) => void;

export type VerbProps = {
  run: RunTableVerb;
  states: TableVerbStates;
  alignment: TableAlignment | null;
  placement: TablePlacement;
  onFirstRow: boolean;
};

function HeaderRowMenuItem({ run, states }: Pick<VerbProps, "run" | "states">) {
  return (
    <EditorMenuCheckboxItem
      data-table-verb="headerRow"
      checked={states.headerRow.active}
      onCheckedChange={() => run("headerRow")}
    >
      <PanelTop aria-hidden />
      {tableVerbLabel("headerRow")}
    </EditorMenuCheckboxItem>
  );
}

function TableVerbItem({
  run,
  states,
  verb,
  icon,
  shortcut,
  destructive = false,
}: {
  run: RunTableVerb;
  states: TableVerbStates;
  verb: TableVerbId;
  icon: ReactNode;
  shortcut?: string;
  destructive?: boolean;
}) {
  const { blockedBy } = states[verb];
  const blockedReason = tableBlockedMessage(verb, blockedBy);

  return (
    <EditorMenuItem
      data-table-verb={verb}
      variant={destructive ? "destructive" : "default"}
      blockedReason={blockedReason}
      onSelect={() => run(verb)}
      note={shortcut}
    >
      {icon}
      {tableVerbLabel(verb)}
    </EditorMenuItem>
  );
}

function MergeSplitItems({ run, states }: Pick<VerbProps, "run" | "states">) {
  return (
    <>
      <TableVerbItem
        run={run}
        states={states}
        verb="mergeCells"
        icon={<TableCellsMerge aria-hidden />}
      />
      <TableVerbItem
        run={run}
        states={states}
        verb="splitCell"
        icon={<TableCellsSplit aria-hidden />}
      />
    </>
  );
}

function RowAxisItems({
  run,
  states,
  onFirstRow,
  includeDelete = true,
}: Pick<VerbProps, "run" | "states" | "onFirstRow"> & { includeDelete?: boolean }) {
  return (
    <>
      {onFirstRow ? (
        <>
          <HeaderRowMenuItem run={run} states={states} />
          <EditorMenuSeparator />
        </>
      ) : null}
      <TableVerbItem
        run={run}
        states={states}
        verb="insertRowAbove"
        icon={<ArrowUpFromLine aria-hidden />}
      />
      <TableVerbItem
        run={run}
        states={states}
        verb="insertRowBelow"
        icon={<ArrowDownFromLine aria-hidden />}
      />
      <EditorMenuSeparator />
      <TableVerbItem
        run={run}
        states={states}
        verb="moveRowUp"
        icon={<MoveUp aria-hidden />}
        shortcut="Alt+↑"
      />
      <TableVerbItem
        run={run}
        states={states}
        verb="moveRowDown"
        icon={<MoveDown aria-hidden />}
        shortcut="Alt+↓"
      />
      {includeDelete ? (
        <>
          <EditorMenuSeparator />
          <TableVerbItem
            run={run}
            states={states}
            verb="deleteRow"
            icon={<Trash2 aria-hidden />}
            destructive
          />
        </>
      ) : null}
    </>
  );
}

function ColumnAxisItems({
  run,
  states,
  includeDelete = true,
}: Pick<VerbProps, "run" | "states"> & { includeDelete?: boolean }) {
  return (
    <>
      <TableVerbItem
        run={run}
        states={states}
        verb="insertColumnLeft"
        icon={<ArrowLeftFromLine aria-hidden />}
      />
      <TableVerbItem
        run={run}
        states={states}
        verb="insertColumnRight"
        icon={<ArrowRightFromLine aria-hidden />}
      />
      <EditorMenuSeparator />
      <TableVerbItem
        run={run}
        states={states}
        verb="moveColumnLeft"
        icon={<MoveLeft aria-hidden />}
        shortcut="Alt+←"
      />
      <TableVerbItem
        run={run}
        states={states}
        verb="moveColumnRight"
        icon={<MoveRight aria-hidden />}
        shortcut="Alt+→"
      />
      {includeDelete ? (
        <>
          <EditorMenuSeparator />
          <TableVerbItem
            run={run}
            states={states}
            verb="deleteColumn"
            icon={<Trash2 aria-hidden />}
            destructive
          />
        </>
      ) : null}
    </>
  );
}

export function TableRowMenuItems(props: VerbProps) {
  return (
    <>
      <RowAxisItems {...props} includeDelete={false} />
      <EditorMenuSeparator />
      <MergeSplitItems {...props} />
      <EditorMenuSeparator />
      <TableSubmenu {...props} />
      <EditorMenuSeparator />
      <TableVerbItem
        run={props.run}
        states={props.states}
        verb="deleteRow"
        icon={<Trash2 aria-hidden />}
        destructive
      />
    </>
  );
}

export function TableColumnMenuItems(props: VerbProps) {
  return (
    <>
      <ColumnAxisItems {...props} includeDelete={false} />
      <EditorMenuSeparator />
      <TableAlignmentItems run={props.run} alignment={props.alignment} />
      <EditorMenuSeparator />
      <MergeSplitItems {...props} />
      <EditorMenuSeparator />
      <TableSubmenu {...props} />
      <EditorMenuSeparator />
      <TableVerbItem
        run={props.run}
        states={props.states}
        verb="deleteColumn"
        icon={<Trash2 aria-hidden />}
        destructive
      />
    </>
  );
}

export function TableCellMenuItems(props: VerbProps) {
  return (
    <>
      <MergeSplitItems {...props} />
      <EditorMenuSeparator />
      <TableMenuSub label={tableChromeCopy.rowVerbs()} icon={<Rows3 aria-hidden />} name="row">
        <RowAxisItems {...props} />
      </TableMenuSub>
      <TableMenuSub
        label={tableChromeCopy.columnVerbs()}
        icon={<Columns3 aria-hidden />}
        name="column"
      >
        <ColumnAxisItems {...props} />
      </TableMenuSub>
      <EditorMenuSeparator />
      <TableAlignmentItems run={props.run} alignment={props.alignment} />
      <EditorMenuSeparator />
      <TableSubmenu {...props} />
    </>
  );
}

export function TableMenuItems({ run, states, alignment, placement }: VerbProps) {
  return (
    <>
      <HeaderRowMenuItem run={run} states={states} />
      <EditorMenuSeparator />
      <TableAlignmentItems run={run} alignment={alignment} />
      <EditorMenuSeparator />
      <EditorMenuLabel>{tableChromeCopy.tablePlacement()}</EditorMenuLabel>
      <EditorMenuRadioGroup
        value={placement}
        onValueChange={(value) => {
          if (value === "center") run("placeCenter");
          else if (value === "right") run("placeRight");
          else run("placeLeft");
        }}
      >
        <EditorMenuRadioItem value="left">
          <AlignHorizontalJustifyStart aria-hidden />
          {tableVerbLabel("placeLeft")}
        </EditorMenuRadioItem>
        <EditorMenuRadioItem value="center">
          <AlignHorizontalJustifyCenter aria-hidden />
          {tableVerbLabel("placeCenter")}
        </EditorMenuRadioItem>
        <EditorMenuRadioItem value="right">
          <AlignHorizontalJustifyEnd aria-hidden />
          {tableVerbLabel("placeRight")}
        </EditorMenuRadioItem>
      </EditorMenuRadioGroup>
      <EditorMenuSeparator />
      <TableVerbItem
        run={run}
        states={states}
        verb="resetColumnWidths"
        icon={<Ruler aria-hidden />}
      />
      <TableVerbItem
        run={run}
        states={states}
        verb="deleteTable"
        icon={<Trash2 aria-hidden />}
        destructive
      />
    </>
  );
}

export function tableMenuPropsFromState(
  editor: Editor,
  state: EditorState,
  target: TableMenuTarget = { kind: "selection" },
): VerbProps {
  return {
    run: (id) => runTableVerbOn(editor, target, id),
    states: tableVerbStates(state, { editable: editor.isEditable }),
    alignment: selectedColumnAlignment(state),
    placement: selectedTablePlacement(state),
    onFirstRow: isFirstRowSelected(state),
  };
}

export function tableMenuProps(
  editor: Editor,
  target: TableMenuTarget = { kind: "selection" },
): VerbProps | null {
  const state = tableTargetState(editor, target);
  if (!state) return null;

  return tableMenuPropsFromState(editor, state, target);
}

export function TableCaretMenuItems({ editor }: { editor: Editor }) {
  const props = tableMenuProps(editor);
  if (!props) return null;

  return (
    <>
      <MergeSplitItems {...props} />
      <EditorMenuSeparator />
      <TableMenuSub label={tableChromeCopy.rowVerbs()} icon={<Rows3 aria-hidden />} name="row">
        <RowAxisItems {...props} />
      </TableMenuSub>
      <TableMenuSub
        label={tableChromeCopy.columnVerbs()}
        icon={<Columns3 aria-hidden />}
        name="column"
      >
        <ColumnAxisItems {...props} />
      </TableMenuSub>
      <TableSubmenu {...props} />
    </>
  );
}

function TableSubmenu(props: VerbProps) {
  return (
    <TableMenuSub
      label={tableChromeCopy.wholeTable()}
      icon={<TableIcon aria-hidden />}
      name="table"
    >
      <TableMenuItems {...props} />
    </TableMenuSub>
  );
}

/**
 * A submenu that spends one Escape, not two.
 *
 * Radix answers Escape inside a submenu by closing the whole menu, which is
 * two steps of the walk home on one key (law 3). Taking the key here closes
 * this list and leaves the menu it opened from standing.
 */
function TableMenuSub({
  label,
  icon,
  name,
  children,
}: {
  label: string;
  icon: ReactNode;
  name: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);

  return (
    <EditorMenuSub open={open} onOpenChange={setOpen}>
      <EditorMenuSubTrigger data-table-submenu={name}>
        {icon}
        {label}
      </EditorMenuSubTrigger>
      <EditorMenuSubContent
        className="min-w-52"
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          setOpen(false);
        }}
      >
        {children}
      </EditorMenuSubContent>
    </EditorMenuSub>
  );
}

function TableAlignmentItems({
  run,
  alignment,
}: {
  run: RunTableVerb;
  alignment: TableAlignment | null;
}) {
  return (
    <>
      <EditorMenuLabel>{tableChromeCopy.textAlignment()}</EditorMenuLabel>
      <EditorMenuRadioGroup
        value={alignment ?? ""}
        onValueChange={(value) => {
          if (value === "left") run("alignLeft");
          else if (value === "center") run("alignCenter");
          else if (value === "right") run("alignRight");
        }}
      >
        <EditorMenuRadioItem value="left" data-table-verb="alignLeft">
          <AlignLeft aria-hidden />
          {tableVerbLabel("alignLeft")}
        </EditorMenuRadioItem>
        <EditorMenuRadioItem value="center" data-table-verb="alignCenter">
          <AlignCenter aria-hidden />
          {tableVerbLabel("alignCenter")}
        </EditorMenuRadioItem>
        <EditorMenuRadioItem value="right" data-table-verb="alignRight">
          <AlignRight aria-hidden />
          {tableVerbLabel("alignRight")}
        </EditorMenuRadioItem>
      </EditorMenuRadioGroup>
    </>
  );
}
