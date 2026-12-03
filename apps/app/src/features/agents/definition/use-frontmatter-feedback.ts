import { loroSyncKey, REMOTE_META } from "@meridian/loro-prosemirror";
import type { Editor } from "@tiptap/core";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { isMap, isScalar, parseDocument } from "yaml";
import { FLASH_MS } from "@/core/editor/extensions/agent-edit-flash";
import type { TextRange } from "@/core/editor/passage-resolution";
import { AGENT_OWNED_KEYS, SKILL_OWNED_KEYS } from "./anchored-findings";
import { type DefinitionKind, definitionReading, isReadableReading } from "./definition-reading";

const PASSAGE_META = "passage-highlight";

function fieldIdForKey(key: string, kind: DefinitionKind): string {
  if (kind === "skill") {
    return SKILL_OWNED_KEYS.has(key) ? key : "other";
  }
  if (!AGENT_OWNED_KEYS.has(key)) return "other";
  if (key === "user-invocable") return "mode";
  if (key === "model") return "models";
  return key;
}

function keyAtFrontmatterOffset(text: string, bodyStart: number, offset: number): string | null {
  if (offset < 0 || offset >= bodyStart) return null;
  const frontmatter = text.slice(0, bodyStart);
  const start = frontmatter.indexOf("\n") + 1;
  const end =
    frontmatter.lastIndexOf(
      "\n",
      frontmatter.endsWith("\n") ? frontmatter.length - 2 : frontmatter.length - 1,
    ) + 1;
  if (start <= 0 || end < start) return null;
  const local = offset - start;
  const block = frontmatter.slice(start, end);
  const doc = parseDocument(block, { keepSourceTokens: true });
  if (!doc.contents || !isMap(doc.contents)) return null;
  for (const pair of doc.contents.items) {
    if (!isScalar(pair.key)) continue;
    const keyStart = pair.key.range?.[0];
    const valueEnd = pair.value?.range?.[1] ?? pair.key.range?.[1];
    if (keyStart === undefined || valueEnd === undefined) continue;
    if (local >= keyStart && local <= valueEnd) return String(pair.key.value);
  }
  return null;
}

function focusFieldElement(container: HTMLElement | null, fieldId: string): boolean {
  if (!container) return false;
  const row = container.querySelector<HTMLElement>(
    `[data-definition-field="${CSS.escape(fieldId)}"]`,
  );
  if (!row) return false;
  const reduceMotion =
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  row.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
  const focusable = row.querySelector<HTMLElement>(
    'input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])',
  );
  focusable?.focus({ preventScroll: true });
  return true;
}

/**
 * Tracks remote edits to frontmatter keys (flashing affected field rows) and
 * handles jumps into `[0, bodyStart)` by scrolling to and focusing the matching row.
 */
export function useFrontmatterFeedback({
  editor,
  kind,
  slug,
  containerRef,
}: {
  editor: Editor;
  kind: DefinitionKind;
  slug: string;
  containerRef: RefObject<HTMLDivElement | null>;
}): ReadonlySet<string> {
  const [flashed, setFlashed] = useState<ReadonlySet<string>>(() => new Set());
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const flashField = useCallback((fieldId: string) => {
    const existing = timersRef.current.get(fieldId);
    if (existing) clearTimeout(existing);
    setFlashed((prev) => {
      if (prev.has(fieldId)) return prev;
      const next = new Set(prev);
      next.add(fieldId);
      return next;
    });
    const timer = setTimeout(() => {
      timersRef.current.delete(fieldId);
      setFlashed((prev) => {
        if (!prev.has(fieldId)) return prev;
        const next = new Set(prev);
        next.delete(fieldId);
        return next;
      });
    }, FLASH_MS);
    timersRef.current.set(fieldId, timer);
  }, []);

  useEffect(
    () => () => {
      for (const timer of timersRef.current.values()) clearTimeout(timer);
      timersRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    const onTransaction = ({ transaction: tr }: { transaction: Editor["state"]["tr"] }) => {
      const afterNode = tr.doc.firstChild;
      if (afterNode?.type.name !== "code_block") return;
      const afterReading = definitionReading(kind, slug, afterNode);

      // 1. Remote edit flash
      if (tr.docChanged && tr.getMeta(loroSyncKey) === REMOTE_META) {
        const beforeNode = tr.before.firstChild;
        if (beforeNode?.type.name === "code_block" && isReadableReading(afterReading)) {
          const beforeReading = definitionReading(kind, slug, beforeNode);
          if (isReadableReading(beforeReading)) {
            const beforeMap = new Map(beforeReading.frontmatter);
            const afterMap = new Map(afterReading.frontmatter);
            const allKeys = new Set([...beforeMap.keys(), ...afterMap.keys()]);
            for (const key of allKeys) {
              if (JSON.stringify(beforeMap.get(key)) !== JSON.stringify(afterMap.get(key))) {
                flashField(fieldIdForKey(key, kind));
              }
            }
          }
        }
      }

      // 2. Jump into [0, bodyStart) via passage-highlight
      const passageRanges = tr.getMeta(PASSAGE_META) as TextRange[] | null | undefined;
      if (
        Array.isArray(passageRanges) &&
        passageRanges.length > 0 &&
        isReadableReading(afterReading)
      ) {
        const offset = passageRanges[0].from - 1;
        if (offset >= 0 && offset < afterReading.bodyStart) {
          const key = keyAtFrontmatterOffset(afterNode.textContent, afterReading.bodyStart, offset);
          const fieldId = key ? fieldIdForKey(key, kind) : "other";
          requestAnimationFrame(() => {
            if (focusFieldElement(containerRef.current, fieldId)) {
              flashField(fieldId);
            }
          });
        }
      }
    };

    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [containerRef, editor, flashField, kind, slug]);

  return flashed;
}
