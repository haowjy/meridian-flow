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
  MessageSquareDashed,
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
import { TooltipProvider } from "@/components/ui/tooltip";
import { openLinkForm } from "@/core/editor/links/editor";
import {
  EditorMenu,
  EditorMenuItem,
  EditorMenuRadioGroup,
  EditorMenuRadioItem,
  EditorMenuSeparator,
  EditorMenuSub,
  EditorMenuSubContent,
  EditorMenuSubTrigger,
} from "@/features/editor/chrome";
import type {
  EditorViewMode,
  InlineCommentDisplay,
} from "@/features/editor/comments/useCommentMarginState";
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
  toggleCommentBlockBlock,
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
  inlineCommentDisplay?: InlineCommentDisplay;
  onInlineCommentDisplayChange?: (display: InlineCommentDisplay) => void;
};

const TOOLBAR_CONTROL_IDS: readonly ToolbarControlId[] = [
  "undo",
  "redo",
  "heading",
  "bold",
  "italic",
  "codeBlock",
  "commentBlock",
  "bulletList",
  "link",
  "alignment",
  "uploadFigure",
];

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
  inlineCommentDisplay,
  onInlineCommentDisplayChange,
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

  const containerRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const viewPickerRef = useRef<HTMLSpanElement | null>(null);
  const dividerRef = useRef<HTMLSpanElement | null>(null);
  const moreProbeRef = useRef<HTMLSpanElement | null>(null);
  const slotRefs = useRef(new Map<ToolbarControlId, HTMLSpanElement>());
  const [visibleCount, setVisibleCount] = useState(TOOLBAR_CONTROL_IDS.length);
  const [moreOpen, setMoreOpen] = useState(false);

  const measure = useCallback(() => {
    const container = containerRef.current;
    const root = rootRef.current;
    const divider = dividerRef.current;
    const probe = moreProbeRef.current;
    if (!container || !root || !divider || !probe || container.clientWidth <= 0) return;
    const gap = Number.parseFloat(getComputedStyle(root).columnGap) || 0;
    const viewWidth = viewPickerRef.current?.getBoundingClientRect().width ?? 0;
    const available = Math.max(0, container.clientWidth - (viewWidth > 0 ? viewWidth + gap : 0));
    const controlWidths = TOOLBAR_CONTROL_IDS.map(
      (id) => slotRefs.current.get(id)?.getBoundingClientRect().width ?? 0,
    );
    const next = computeVisibleCount({
      available,
      gap,
      dividerWidth: divider.getBoundingClientRect().width,
      moreWidth: probe.getBoundingClientRect().width,
      controlWidths,
    });
    setVisibleCount((current) => (current === next ? current : next));
  }, []);

  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (containerRef.current) observer.observe(containerRef.current);
    if (moreProbeRef.current) observer.observe(moreProbeRef.current);
    if (viewPickerRef.current) observer.observe(viewPickerRef.current);
    return () => observer.disconnect();
  }, [measure]);

  const overflowIds = TOOLBAR_CONTROL_IDS.slice(visibleCount);
  const hasOverflow = overflowIds.length > 0;
  const showDivider = visibleCount > HISTORY_CONTROL_COUNT;

  useEffect(() => {
    if (!hasOverflow && moreOpen) setMoreOpen(false);
  }, [hasOverflow, moreOpen]);

  const bindSlot = (id: ToolbarControlId) => (node: HTMLSpanElement | null) => {
    if (node) slotRefs.current.set(id, node);
    else slotRefs.current.delete(id);
  };

  const headingIcon = headingLevel === null ? Heading : HEADING_ICONS[headingLevel];
  const alignmentIcon = ALIGNMENT_ICONS[alignment];

  const renderInlineControl = (id: ToolbarControlId, hidden: boolean): ReactNode => {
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
      case "commentBlock":
        return (
          <ToolbarControl
            id="commentBlock"
            state={controls.commentBlock}
            onPress={run(toggleCommentBlockBlock)}
          >
            <MessageSquareDashed aria-hidden />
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

  const renderOverflowItem = (id: ToolbarControlId): ReactNode => {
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
      case "commentBlock":
        return (
          <EditorMenuItem
            key={id}
            selected={state.active}
            blockedReason={blockedReason}
            onSelect={run(toggleCommentBlockBlock)}
          >
            <MessageSquareDashed aria-hidden />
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
        ref={containerRef}
        className="flex min-w-0 flex-1 items-center gap-1"
        role="toolbar"
        aria-label={t`Editor formatting toolbar`}
      >
        {/* Formatting controls overflow into More; View sits right beside them and never enters More. */}
        <div ref={rootRef} className="relative flex min-w-0 items-center gap-1">
          {TOOLBAR_CONTROL_IDS.map((id, index) => {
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
        {viewMode && onViewModeChange ? (
          <span ref={viewPickerRef} className="inline-flex shrink-0">
            <ToolbarViewModePicker
              editor={editor}
              viewMode={viewMode}
              onViewModeChange={onViewModeChange}
              inlineCommentDisplay={inlineCommentDisplay}
              onInlineCommentDisplayChange={onInlineCommentDisplayChange}
            />
          </span>
        ) : null}
      </div>
    </TooltipProvider>
  );
});

function ToolbarViewModePicker({
  editor,
  viewMode,
  onViewModeChange,
  inlineCommentDisplay,
  onInlineCommentDisplayChange,
}: {
  editor: Editor | null;
  viewMode: EditorViewMode;
  onViewModeChange: (mode: EditorViewMode) => void;
  inlineCommentDisplay?: InlineCommentDisplay;
  onInlineCommentDisplayChange?: (display: InlineCommentDisplay) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = viewMode === "clean" ? t`Clean` : viewMode === "review" ? t`Review` : t`Writing`;
  const tooltip =
    viewMode === "clean"
      ? t`View: Clean prose. Plain reader text; web links stay visible.`
      : viewMode === "review"
        ? t`View: Review. Comments without references.`
        : t`View: Writing. Shows references and comments.`;

  return (
    <div className="flex shrink-0 items-center gap-1">
      <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden />
      <EditorMenu
        editor={editor}
        id="toolbar-view-mode"
        open={open}
        onOpenChange={setOpen}
        align="end"
        className="w-60"
        trigger={<ViewModeTrigger viewMode={viewMode} label={label} tooltip={tooltip} />}
      >
        <EditorMenuRadioGroup
          value={viewMode}
          onValueChange={(value) => onViewModeChange(value as EditorViewMode)}
        >
          <EditorMenuRadioItem value="writing" className="items-start py-1.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-medium text-foreground">{t`Writing`}</span>
              <span className="text-[11px] leading-snug text-muted-foreground">
                {t`Shows references and comments`}
              </span>
            </div>
          </EditorMenuRadioItem>
          <EditorMenuRadioItem value="review" className="items-start py-1.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-medium text-foreground">{t`Review`}</span>
              <span className="text-[11px] leading-snug text-muted-foreground">
                {t`Comments without references`}
              </span>
            </div>
          </EditorMenuRadioItem>
          <EditorMenuRadioItem value="clean" className="items-start py-1.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-medium text-foreground">{t`Clean prose`}</span>
              <span className="text-[11px] leading-snug text-muted-foreground">
                {t`Plain reader text; web links stay visible`}
              </span>
            </div>
          </EditorMenuRadioItem>
        </EditorMenuRadioGroup>
        {inlineCommentDisplay && onInlineCommentDisplayChange ? (
          <>
            <EditorMenuSeparator />
            <div className="px-2 py-1.5">
              <div className="mb-1.5 text-xs font-medium text-foreground">{t`Inline comments`}</div>
              <fieldset
                aria-label={t`Inline comments`}
                className="m-0 grid grid-cols-3 gap-0.5 rounded-md border-0 bg-ink-fill p-0.5"
              >
                {(
                  [
                    ["collapsed", t`Collapsed`],
                    ["expanded", t`Expanded`],
                    ["hidden", t`Hidden`],
                  ] as const
                ).map(([value, optionLabel]) => {
                  const active = inlineCommentDisplay === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onInlineCommentDisplayChange(value)}
                      className={cn(
                        "rounded-[5px] px-2 py-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-focus",
                        active
                          ? "bg-card text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {optionLabel}
                    </button>
                  );
                })}
              </fieldset>
            </div>
          </>
        ) : null}
      </EditorMenu>
    </div>
  );
}

function ViewModeTrigger({
  viewMode,
  label,
  tooltip,
  ...rest
}: ComponentProps<"button"> & {
  viewMode: EditorViewMode;
  label: string;
  tooltip: string;
}) {
  return (
    <ToolbarControlTooltip label={tooltip}>
      <Button
        {...rest}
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
    </ToolbarControlTooltip>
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
