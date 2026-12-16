import { t } from "@lingui/core/macro";
import type { AgentFiles, AgentFinding } from "@meridian/contracts/agents";
import { type NodeViewProps, useEditorState } from "@tiptap/react";
import {
  createContext,
  type KeyboardEvent,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useModelOptions } from "@/client/query/useModelOptions";
import {
  FrontmatterDisclosure,
  frontmatterFormClass,
} from "@/core/editor/extensions/FrontmatterNodeView";
import { frontmatterUiKey } from "@/core/editor/extensions/frontmatter-ui";
import { RawYamlRepair } from "@/core/editor/extensions/RawYamlRepair";
import { handleEditorUndoKeyDown } from "@/core/properties/use-synced-text-field";
import { cn } from "@/lib/utils";
import { AgentFields } from "./AgentFields";
import { AGENT_OWNED_KEYS, SKILL_OWNED_KEYS, useAnchoredFindings } from "./anchored-findings";
import {
  definitionReading,
  isReadableReading,
  type ReadableDefinitionReading,
} from "./definition-reading";
import type { DefinitionTarget } from "./definition-target";
import { summarizeAgentCard, summarizeSkillCard } from "./property-summaries";
import { SkillFields } from "./SkillFields";
import { useFieldWrite } from "./use-field-write";
import { useFrontmatterFeedback } from "./use-frontmatter-feedback";

export const AgentPropertiesContext = createContext<{
  target: DefinitionTarget;
  projectId: string;
  filesQuery: AgentFiles | null;
  fileFindings: readonly AgentFinding[];
} | null>(null);

export function DefinitionFields({ node, editor, getPos }: NodeViewProps) {
  const properties = useContext(AgentPropertiesContext);
  if (!properties) throw new Error("Missing Agent Properties context");
  const {
    target: { kind, slug },
    projectId,
    filesQuery,
    fileFindings,
  } = properties;
  const current = definitionReading(kind, slug, node);
  const lastReadable = useRef<ReadableDefinitionReading | null>(null);
  const valid = isReadableReading(current);
  useEffect(() => {
    if (valid) lastReadable.current = current;
  }, [valid, current]);
  const reading = valid ? current : lastReadable.current;
  const held = !valid;
  const ui = useEditorState({
    editor,
    selector: ({ editor }) => ({
      editable: editor.isEditable,
      action: frontmatterUiKey.getState(editor.state),
    }),
  });
  const editable = ui.editable && !held;
  const toggleRef = useRef<HTMLDivElement>(null);
  const lastAction = useRef(ui.action?.token ?? 0);
  const containerRef = useRef<HTMLFieldSetElement | null>(null);
  const [cardOpen, setCardOpen] = useState(
    () => node.textContent === "" && ui.action?.action === "add",
  );
  const [openFieldId, setOpenFieldId] = useState<string | null>(null);
  const write = useFieldWrite(editor, kind, slug, getPos);
  const ownedKeys = kind === "skill" ? SKILL_OWNED_KEYS : AGENT_OWNED_KEYS;
  const anchored = useAnchoredFindings(fileFindings, reading, kind, ownedKeys);
  const modelQuery = useModelOptions(kind === "agent");

  const handleJumpToField = useCallback((fieldId: string) => {
    setCardOpen(true);
    setOpenFieldId(fieldId);
  }, []);

  const flashedFields = useFrontmatterFeedback({
    editor,
    kind,
    slug,
    containerRef,
    onJumpToField: handleJumpToField,
  });

  // Close the open field row when clicking outside it (ignoring portalled menus/dialogs).
  useEffect(() => {
    if (!openFieldId) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest(
          "[data-radix-popper-content-wrapper], [role='dialog'], [role='menu'], [role='listbox']",
        )
      ) {
        return;
      }
      const openRow = containerRef.current?.querySelector(
        `[data-definition-field="${CSS.escape(openFieldId)}"]`,
      );
      if (openRow?.contains(target)) return;
      setOpenFieldId(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [openFieldId]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    handleEditorUndoKeyDown(editor, event, false);
    if (event.key !== "Escape" || !openFieldId || event.defaultPrevented) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    const closingId = openFieldId;
    setOpenFieldId(null);
    requestAnimationFrame(() => {
      const trigger = containerRef.current?.querySelector<HTMLButtonElement>(
        `[data-definition-field="${CSS.escape(closingId)}"] > button`,
      );
      trigger?.focus();
    });
  };

  const toggleField = useCallback((id: string) => {
    setOpenFieldId((current) => (current === id ? null : id));
  }, []);

  useEffect(() => {
    if (!ui.action || ui.action.token === lastAction.current) return;
    lastAction.current = ui.action.token;
    setCardOpen(true);
    requestAnimationFrame(() => toggleRef.current?.querySelector("button")?.focus());
  }, [ui.action]);

  const cardSummary = reading
    ? kind === "skill"
      ? summarizeSkillCard(reading)
      : summarizeAgentCard(reading, modelQuery.data)
    : undefined;

  return (
    <fieldset
      ref={containerRef}
      className="m-0 min-w-0 border-0 p-0"
      data-definition-fields=""
      data-definition-kind={kind}
      data-definition-held={held || undefined}
      onKeyDown={handleKeyDown}
    >
      <div ref={toggleRef}>
        <FrontmatterDisclosure
          open={cardOpen}
          summary={
            held ? (
              <span className="truncate text-destructive">{t`Unreadable YAML`}</span>
            ) : (
              <span className="truncate">{cardSummary}</span>
            )
          }
          onToggle={() => {
            if (cardOpen) setOpenFieldId(null);
            setCardOpen(!cardOpen);
          }}
        />
      </div>

      {cardOpen ? (
        <div className={frontmatterFormClass}>
          {held && (
            <RawYamlRepair
              editor={editor}
              getPos={getPos}
              text={node.textContent}
              editable={ui.editable}
            />
          )}
          {reading ? (
            <div className={cn(held && "mt-2 opacity-55")}>
              {kind === "skill" ? (
                <SkillFields
                  editor={editor}
                  slug={slug}
                  reading={reading}
                  findings={anchored}
                  editable={editable}
                  held={held}
                  openFieldId={openFieldId}
                  onToggleField={toggleField}
                  onOpenField={setOpenFieldId}
                  flashedFields={flashedFields}
                  write={write}
                />
              ) : (
                <AgentFields
                  projectId={projectId}
                  editor={editor}
                  slug={slug}
                  reading={reading}
                  filesQuery={filesQuery}
                  findings={anchored}
                  editable={editable}
                  held={held}
                  openFieldId={openFieldId}
                  onToggleField={toggleField}
                  onOpenField={setOpenFieldId}
                  flashedFields={flashedFields}
                  write={write}
                />
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}
