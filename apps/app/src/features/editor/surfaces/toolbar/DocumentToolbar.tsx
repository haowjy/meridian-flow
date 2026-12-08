import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import type { TrackedSchemaType } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  Code,
  Ellipsis,
  Eye,
  EyeOff,
  Heading,
  ImageUp,
  Italic,
  Link as LinkIcon,
  List,
  type LucideIcon,
  Redo2,
  Undo2,
} from "lucide-react";
import {
  type ComponentProps,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { openLinkForm } from "@/core/editor/links";
import {
  EditorMenu,
  EditorMenuItem,
  EditorMenuRadioGroup,
  EditorMenuRadioItem,
  EditorMenuSub,
  EditorMenuSubContent,
  EditorMenuSubTrigger,
} from "@/features/editor/chrome";
import type { EditorViewMode } from "@/features/editor/comments";
import { cn } from "@/lib/utils";
import { BlockTypeMenuItem, HEADING_ICONS } from "./BlockTypeMenuItem";
import { ToolbarButton, ToolbarControlTooltip, toolbarControlClass } from "./ToolbarButton";
import {
  canRedoDocument,
  canUndoDocument,
  currentAlignmentValue,
  currentHeadingLevel,
  documentToolbarControls,
  redoDocument,
  setToolbarAlignment,
  type ToolbarAlignmentValue,
  type ToolbarControlId,
  type ToolbarControlState,
  textLevelStates,
  toggleBulletListBlock,
  toggleCodeBlockBlock,
  toggleTextMark,
  undoDocument,
} from "./toolbar-commands";
import { blockedReasonMessage, toolbarControlLabel } from "./toolbar-copy";

export type DocumentToolbarProps = {
  editor: Editor | null;
  editable?: boolean;
  schemaType?: TrackedSchemaType;
  onUploadFigure?: () => void;
  uploadAvailable?: boolean;
  viewMode?: EditorViewMode;
  onViewModeChange?: (mode: EditorViewMode) => void;
};

type ToolbarSlotId = ToolbarControlId | "viewMode";

const BASE_TOOLBAR_IDS: readonly ToolbarControlId[] = [
  "undo",
  "redo",
  "heading",
  "bold",
  "italic",
  "codeBlock",
  "bulletList",
  "link",
  "alignment",
  "uploadFigure",
];
const WITH_VIEW_MODE_IDS: readonly ToolbarSlotId[] = [...BASE_TOOLBAR_IDS, "viewMode"];

const HISTORY_CONTROL_COUNT = 2;

const HIDDEN_SLOT_CLASS = "pointer-events-none invisible absolute left-0 top-0";

function computeVisibleCount({
  available,
  gap,
  dividerWidth,
  moreWidth,
  controlWidths,
}: {
  available: number;
  gap: number;
  dividerWidth: number;
  moreWidth: number;
  controlWidths: readonly number[];
}): number {
  const total = controlWidths.length;
  const fits = (count: number) => {
    const overflow = count < total;
    const hasDivider = count > HISTORY_CONTROL_COUNT;
    let width = 0;
    for (let i = 0; i < count; i++) width += controlWidths[i] ?? 0;
    if (hasDivider) width += dividerWidth;
    if (overflow) width += moreWidth;
    const items = count + (hasDivider ? 1 : 0) + (overflow ? 1 : 0);
    width += gap * Math.max(0, items - 1);
    return width <= available + 0.5;
  };
  for (let count = total; count >= 0; count--) {
    if (fits(count)) return count;
  }
  return 0;
}

export const DocumentToolbar = memo(function DocumentToolbar({
  editor,
  editable = true,
  schemaType = "document",
  onUploadFigure,
  uploadAvailable = true,
  viewMode,
  onViewModeChange,
}: DocumentToolbarProps) {
  useLingui();
  const selectToolbarState = useCallback(
    ({ editor: target }: { editor: Editor | null }) => ({
      controls: documentToolbarControls({
        editor: target,
        editable,
        schemaType,
        canUndo: canUndoDocument(target),
        canRedo: canRedoDocument(target),
        imageUploadAvailable: uploadAvailable,
      }),
      alignment:
        target && !target.isDestroyed ? currentAlignmentValue(target) : ("default" as const),
      headingLevel: target && !target.isDestroyed ? currentHeadingLevel(target) : null,
    }),
    [editable, schemaType, uploadAvailable],
  );
  const { controls, alignment, headingLevel } =
    useEditorState({
      editor,
      selector: selectToolbarState,
    }) ?? selectToolbarState({ editor });
  const run = (command: (editor: Editor) => unknown) => () => {
    if (editor && !editor.isDestroyed) command(editor);
  };

  const hasViewMode = Boolean(viewMode && onViewModeChange);
  const slotIds: readonly ToolbarSlotId[] = hasViewMode ? WITH_VIEW_MODE_IDS : BASE_TOOLBAR_IDS;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const dividerRef = useRef<HTMLSpanElement | null>(null);
  const moreProbeRef = useRef<HTMLSpanElement | null>(null);
  const slotRefs = useRef(new Map<ToolbarSlotId, HTMLSpanElement>());
  const [visibleCount, setVisibleCount] = useState(slotIds.length);
  const [moreOpen, setMoreOpen] = useState(false);

  const measure = useCallback(() => {
    const root = rootRef.current;
    const divider = dividerRef.current;
    const probe = moreProbeRef.current;
    if (!root || !divider || !probe || root.clientWidth <= 0) return;
    const gap = Number.parseFloat(getComputedStyle(root).columnGap) || 0;
    const controlWidths = slotIds.map(
      (id) => slotRefs.current.get(id)?.getBoundingClientRect().width ?? 0,
    );
    const next = computeVisibleCount({
      available: root.clientWidth,
      gap,
      dividerWidth: divider.getBoundingClientRect().width,
      moreWidth: probe.getBoundingClientRect().width,
      controlWidths,
    });
    setVisibleCount((current) => (current === next ? current : next));
  }, [slotIds]);

  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (rootRef.current) observer.observe(rootRef.current);
    if (moreProbeRef.current) observer.observe(moreProbeRef.current);
    return () => observer.disconnect();
  }, [measure, viewMode]);

  const overflowIds = slotIds.slice(visibleCount);
  const hasOverflow = overflowIds.length > 0;
  const showDivider = visibleCount > HISTORY_CONTROL_COUNT;

  useEffect(() => {
    if (!hasOverflow && moreOpen) setMoreOpen(false);
  }, [hasOverflow, moreOpen]);

  const bindSlot = (id: ToolbarSlotId) => (node: HTMLSpanElement | null) => {
    if (node) slotRefs.current.set(id, node);
    else slotRefs.current.delete(id);
  };

  const headingIcon = headingLevel === null ? Heading : HEADING_ICONS[headingLevel];
  const alignmentIcon = ALIGNMENT_ICONS[alignment];

  const renderInlineControl = (id: ToolbarSlotId, hidden: boolean): ReactNode => {
    if (id === "viewMode") {
      if (!viewMode || !onViewModeChange) return null;
      return <ToolbarViewModePicker viewMode={viewMode} onViewModeChange={onViewModeChange} />;
    }
    switch (id) {
      case "undo":
        return (
          <ToolbarControl id="undo" state={controls.undo} onPress={run(undoDocument)}>
            <Undo2 aria-hidden />
          </ToolbarControl>
        );
      case "redo":
        return (
          <ToolbarControl id="redo" state={controls.redo} onPress={run(redoDocument)}>
            <Redo2 aria-hidden />
          </ToolbarControl>
        );
      case "heading":
        return (
          <ToolbarMenuControl
            editor={editor}
            id="heading"
            state={controls.heading}
            icon={headingIcon}
            hidden={hidden}
          >
            {(target) =>
              textLevelStates(target).map(({ id: blockId, state }) => (
                <BlockTypeMenuItem
                  key={blockId}
                  editor={target}
                  id={blockId}
                  active={state.active}
                  blockedReason={blockedReasonMessage("block-type", state.blockedBy)}
                />
              ))
            }
          </ToolbarMenuControl>
        );
      case "bold":
        return (
          <ToolbarControl
            id="bold"
            state={controls.bold}
            onPress={run((target) => toggleTextMark(target, "strong"))}
          >
            <Bold aria-hidden />
          </ToolbarControl>
        );
      case "italic":
        return (
          <ToolbarControl
            id="italic"
            state={controls.italic}
            onPress={run((target) => toggleTextMark(target, "em"))}
          >
            <Italic aria-hidden />
          </ToolbarControl>
        );
      case "codeBlock":
        return (
          <ToolbarControl
            id="codeBlock"
            state={controls.codeBlock}
            onPress={run(toggleCodeBlockBlock)}
          >
            <Code aria-hidden />
          </ToolbarControl>
        );
      case "bulletList":
        return (
          <ToolbarControl
            id="bulletList"
            state={controls.bulletList}
            onPress={run(toggleBulletListBlock)}
          >
            <List aria-hidden />
          </ToolbarControl>
        );
      case "link":
        return (
          <ToolbarControl id="link" state={controls.link} onPress={() => openLinkForm(editor)}>
            <LinkIcon aria-hidden />
          </ToolbarControl>
        );
      case "alignment":
        return (
          <ToolbarMenuControl
            editor={editor}
            id="alignment"
            state={controls.alignment}
            icon={alignmentIcon}
            hidden={hidden}
          >
            {(target) => (
              <EditorMenuRadioGroup
                value={alignment}
                onValueChange={(next) => setToolbarAlignment(target, next as ToolbarAlignmentValue)}
              >
                <EditorMenuRadioItem value="default">
                  <AlignLeft aria-hidden />
                  {t`Default alignment`}
                </EditorMenuRadioItem>
                <EditorMenuRadioItem value="center">
                  <AlignCenter aria-hidden />
                  {t`Center`}
                </EditorMenuRadioItem>
                <EditorMenuRadioItem value="right">
                  <AlignRight aria-hidden />
                  {t`Right`}
                </EditorMenuRadioItem>
              </EditorMenuRadioGroup>
            )}
          </ToolbarMenuControl>
        );
      case "uploadFigure":
        return (
          <ToolbarControl
            id="uploadFigure"
            state={controls.uploadFigure}
            onPress={() => onUploadFigure?.()}
          >
            <ImageUp aria-hidden />
          </ToolbarControl>
        );
    }
  };

  const renderOverflowItem = (id: ToolbarSlotId): ReactNode => {
    if (id === "viewMode") {
      if (!viewMode || !onViewModeChange) return null;
      const ViewIcon = viewMode === "clean" ? EyeOff : Eye;
      return (
        <EditorMenuSub key={id}>
          <EditorMenuSubTrigger>
            <ViewIcon aria-hidden />
            {t`View`}
          </EditorMenuSubTrigger>
          <EditorMenuSubContent>
            <EditorMenuRadioGroup
              value={viewMode}
              onValueChange={(next) => onViewModeChange(next as EditorViewMode)}
            >
              <EditorMenuRadioItem value="writing">{t`Writing`}</EditorMenuRadioItem>
              <EditorMenuRadioItem value="review">{t`Review`}</EditorMenuRadioItem>
              <EditorMenuRadioItem value="clean">{t`Clean prose`}</EditorMenuRadioItem>
            </EditorMenuRadioGroup>
          </EditorMenuSubContent>
        </EditorMenuSub>
      );
    }
    const state = controls[id];
    const label = toolbarControlLabel(id);
    const blockedReason = blockedReasonMessage(id, editor ? state.blockedBy : "editor-loading");

    switch (id) {
      case "undo":
        return (
          <EditorMenuItem key={id} blockedReason={blockedReason} onSelect={run(undoDocument)}>
            <Undo2 aria-hidden />
            {label}
          </EditorMenuItem>
        );
      case "redo":
        return (
          <EditorMenuItem key={id} blockedReason={blockedReason} onSelect={run(redoDocument)}>
            <Redo2 aria-hidden />
            {label}
          </EditorMenuItem>
        );
      case "heading": {
        const HeadingIcon = headingIcon;
        if (!editor || blockedReason) {
          return (
            <EditorMenuItem key={id} selected={state.active} blockedReason={blockedReason}>
              <HeadingIcon aria-hidden />
              {label}
            </EditorMenuItem>
          );
        }
        return (
          <EditorMenuSub key={id}>
            <EditorMenuSubTrigger>
              <HeadingIcon aria-hidden />
              {label}
            </EditorMenuSubTrigger>
            <EditorMenuSubContent>
              {textLevelStates(editor).map(({ id: blockId, state: blockState }) => (
                <BlockTypeMenuItem
                  key={blockId}
                  editor={editor}
                  id={blockId}
                  active={blockState.active}
                  blockedReason={blockedReasonMessage("block-type", blockState.blockedBy)}
                />
              ))}
            </EditorMenuSubContent>
          </EditorMenuSub>
        );
      }
      case "bold":
        return (
          <EditorMenuItem
            key={id}
            selected={state.active}
            blockedReason={blockedReason}
            onSelect={run((target) => toggleTextMark(target, "strong"))}
          >
            <Bold aria-hidden />
            {label}
          </EditorMenuItem>
        );
      case "italic":
        return (
          <EditorMenuItem
            key={id}
            selected={state.active}
            blockedReason={blockedReason}
            onSelect={run((target) => toggleTextMark(target, "em"))}
          >
            <Italic aria-hidden />
            {label}
          </EditorMenuItem>
        );
      case "codeBlock":
        return (
          <EditorMenuItem
            key={id}
            selected={state.active}
            blockedReason={blockedReason}
            onSelect={run(toggleCodeBlockBlock)}
          >
            <Code aria-hidden />
            {label}
          </EditorMenuItem>
        );
      case "bulletList":
        return (
          <EditorMenuItem
            key={id}
            selected={state.active}
            blockedReason={blockedReason}
            onSelect={run(toggleBulletListBlock)}
          >
            <List aria-hidden />
            {label}
          </EditorMenuItem>
        );
      case "link":
        return (
          <EditorMenuItem
            key={id}
            selected={state.active}
            blockedReason={blockedReason}
            onSelect={() => openLinkForm(editor)}
          >
            <LinkIcon aria-hidden />
            {label}
          </EditorMenuItem>
        );
      case "alignment": {
        const AlignmentIcon = alignmentIcon;
        if (!editor || blockedReason) {
          return (
            <EditorMenuItem key={id} selected={state.active} blockedReason={blockedReason}>
              <AlignmentIcon aria-hidden />
              {label}
            </EditorMenuItem>
          );
        }
        return (
          <EditorMenuSub key={id}>
            <EditorMenuSubTrigger>
              <AlignmentIcon aria-hidden />
              {label}
            </EditorMenuSubTrigger>
            <EditorMenuSubContent>
              <EditorMenuRadioGroup
                value={alignment}
                onValueChange={(next) => setToolbarAlignment(editor, next as ToolbarAlignmentValue)}
              >
                <EditorMenuRadioItem value="default">
                  <AlignLeft aria-hidden />
                  {t`Default alignment`}
                </EditorMenuRadioItem>
                <EditorMenuRadioItem value="center">
                  <AlignCenter aria-hidden />
                  {t`Center`}
                </EditorMenuRadioItem>
                <EditorMenuRadioItem value="right">
                  <AlignRight aria-hidden />
                  {t`Right`}
                </EditorMenuRadioItem>
              </EditorMenuRadioGroup>
            </EditorMenuSubContent>
          </EditorMenuSub>
        );
      }
      case "uploadFigure":
        return (
          <EditorMenuItem
            key={id}
            blockedReason={blockedReason}
            onSelect={() => onUploadFigure?.()}
          >
            <ImageUp aria-hidden />
            {label}
          </EditorMenuItem>
        );
    }
  };

  return (
    <TooltipProvider delayDuration={400}>
      <div
        className="flex min-w-0 flex-1 items-center gap-1"
        role="toolbar"
        aria-label={t`Editor formatting toolbar`}
      >
        {/* Formatting controls and View overflow into More; Comments & References stay on the right. */}
        <div ref={rootRef} className="relative flex min-w-0 flex-1 items-center gap-1">
          {slotIds.map((id, index) => {
            const hidden = index >= visibleCount;
            return (
              <span key={id} className="contents">
                {index === HISTORY_CONTROL_COUNT ? (
                  <span
                    ref={dividerRef}
                    aria-hidden
                    className={cn(
                      "flex h-3.5 shrink-0 items-center px-0.5",
                      !showDivider && HIDDEN_SLOT_CLASS,
                    )}
                  >
                    <span className="h-full w-px bg-border-subtle" />
                  </span>
                ) : null}
                <span
                  ref={bindSlot(id)}
                  inert={hidden ? true : undefined}
                  aria-hidden={hidden || undefined}
                  className={cn("inline-flex shrink-0", hidden && HIDDEN_SLOT_CLASS)}
                >
                  {renderInlineControl(id, hidden)}
                </span>
              </span>
            );
          })}
          {hasOverflow ? (
            <EditorMenu
              editor={editor}
              id="toolbar-overflow"
              open={moreOpen}
              onOpenChange={setMoreOpen}
              align="end"
              trigger={<MoreTrigger label={t`More`} />}
            >
              {overflowIds.map(renderOverflowItem)}
            </EditorMenu>
          ) : null}
          <span
            ref={moreProbeRef}
            inert
            aria-hidden
            className={cn("inline-flex shrink-0", HIDDEN_SLOT_CLASS)}
          >
            <Button type="button" variant="ghost" size="icon-xs" tabIndex={-1}>
              <Ellipsis aria-hidden />
            </Button>
          </span>
        </div>
      </div>
    </TooltipProvider>
  );
});

function ToolbarViewModePicker({
  viewMode,
  onViewModeChange,
}: {
  viewMode: EditorViewMode;
  onViewModeChange: (mode: EditorViewMode) => void;
}) {
  const label = viewMode === "clean" ? t`Clean` : viewMode === "review" ? t`Review` : t`Writing`;
  const tooltip =
    viewMode === "clean"
      ? t`View: Clean prose — plain reader text; web links stay visible`
      : viewMode === "review"
        ? t`View: Review — comments without references`
        : t`View: Writing — shows references and comments`;

  return (
    <div className="flex shrink-0 items-center gap-1">
      <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden />
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                aria-label={tooltip}
                className={cn(
                  "h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground",
                  viewMode !== "writing" && "font-medium text-foreground",
                )}
              >
                {viewMode === "clean" ? (
                  <EyeOff className="size-3.5" aria-hidden />
                ) : (
                  <Eye className="size-3.5" aria-hidden />
                )}
                <span className="hidden @xl:inline">{label}</span>
                <ChevronDown className="size-3 opacity-60" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{tooltip}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuRadioGroup
            value={viewMode}
            onValueChange={(value) => onViewModeChange(value as EditorViewMode)}
          >
            <DropdownMenuRadioItem value="writing" className="items-start py-1.5">
              <div className="flex flex-col gap-0.5">
                <span className="text-xs font-medium text-foreground">{t`Writing`}</span>
                <span className="text-[11px] leading-snug text-muted-foreground">
                  {t`Shows references and comments`}
                </span>
              </div>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="review" className="items-start py-1.5">
              <div className="flex flex-col gap-0.5">
                <span className="text-xs font-medium text-foreground">{t`Review`}</span>
                <span className="text-[11px] leading-snug text-muted-foreground">
                  {t`Comments without references`}
                </span>
              </div>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="clean" className="items-start py-1.5">
              <div className="flex flex-col gap-0.5">
                <span className="text-xs font-medium text-foreground">{t`Clean prose`}</span>
                <span className="text-[11px] leading-snug text-muted-foreground">
                  {t`Plain reader text; web links stay visible`}
                </span>
              </div>
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function ToolbarControl({
  id,
  state,
  onPress,
  children,
}: {
  id: ToolbarControlId;
  state: ToolbarControlState;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <ToolbarButton
      label={toolbarControlLabel(id)}
      blockedReason={blockedReasonMessage(id, state.blockedBy)}
      active={state.active}
      onPress={onPress}
    >
      {children}
    </ToolbarButton>
  );
}

const ALIGNMENT_ICONS = {
  default: AlignLeft,
  center: AlignCenter,
  right: AlignRight,
} as const;

function ToolbarMenuControl({
  editor,
  id,
  state,
  icon,
  hidden = false,
  children,
}: {
  editor: Editor | null;
  id: ToolbarControlId;
  state: ToolbarControlState;
  icon: LucideIcon;
  hidden?: boolean;
  children: (editor: Editor) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (hidden && open) setOpen(false);
  }, [hidden, open]);
  const label = toolbarControlLabel(id);
  const blockedReason = blockedReasonMessage(id, editor ? state.blockedBy : "editor-loading");

  if (!editor || blockedReason) {
    return (
      <MenuTrigger label={label} blockedReason={blockedReason} active={state.active} icon={icon} />
    );
  }

  return (
    <EditorMenu
      editor={editor}
      id={`toolbar-${id}`}
      open={open}
      onOpenChange={setOpen}
      align="start"
      trigger={<MenuTrigger label={label} active={state.active} icon={icon} />}
    >
      {children(editor)}
    </EditorMenu>
  );
}

function MoreTrigger({ label, ...rest }: ComponentProps<"button"> & { label: string }) {
  return (
    <ToolbarControlTooltip label={label}>
      <Button {...rest} type="button" variant="ghost" size="icon-xs" aria-label={label}>
        <Ellipsis aria-hidden />
      </Button>
    </ToolbarControlTooltip>
  );
}

/**
 * A menu control's button, live or greyed.
 *
 * The rest props are the menu's. `EditorMenu` hands its trigger to Radix as a
 * slot, so the press, the ARIA state, and the anchor's ref arrive here and go
 * on through the tooltip to the button — a trigger that swallowed them would
 * be a control that cannot be opened.
 */
function MenuTrigger({
  label,
  blockedReason,
  active,
  icon: Icon,
  ...rest
}: ComponentProps<"button"> & {
  label: string;
  blockedReason?: string | null;
  active: boolean;
  icon: LucideIcon;
}) {
  const blocked = Boolean(blockedReason);

  return (
    <ToolbarControlTooltip label={label} blockedReason={blockedReason}>
      <Button
        {...rest}
        type="button"
        variant="ghost"
        size="xs"
        aria-label={label}
        aria-pressed={active || undefined}
        aria-disabled={blocked || undefined}
        className={cn(
          "gap-px px-1 has-[>svg]:px-1 coarse:min-w-11",
          toolbarControlClass({ active, blocked }),
        )}
      >
        <Icon className="size-3.5" aria-hidden />
        <ChevronDown className="size-2.5 text-muted-foreground" aria-hidden />
      </Button>
    </ToolbarControlTooltip>
  );
}
