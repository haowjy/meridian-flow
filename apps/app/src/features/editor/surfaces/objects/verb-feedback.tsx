import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  type EditorNotice,
  EditorNoticePill,
  manuscriptOverlay,
  useAnchorRect,
} from "@/features/editor/chrome";

export type RunVerb = (work: Promise<unknown>, verb: Verb) => void;

type Verb = "copy" | "download";

const ANSWER = {
  copy: { done: () => t`Copied`, failed: () => t`Couldn't copy` },
  download: { done: () => t`Downloaded`, failed: () => t`Couldn't download` },
} satisfies Record<Verb, { done: () => string; failed: () => string }>;

export function useVerbFeedback(): {
  notice: (EditorNotice & { token: number }) | null;
  dismiss: () => void;
  run: RunVerb;
} {
  const [notice, setNotice] = useState<(EditorNotice & { token: number }) | null>(null);
  const nextToken = useRef(0);

  const dismiss = useCallback(() => setNotice(null), []);

  const run = useCallback((work: Promise<unknown>, verb: Verb) => {
    work.then(
      () => {
        nextToken.current += 1;
        setNotice({ tone: "done", message: ANSWER[verb].done(), token: nextToken.current });
      },
      (error: unknown) => {
        console.warn(`[${verb}] failed`, error);
        nextToken.current += 1;
        setNotice({ tone: "failed", message: ANSWER[verb].failed(), token: nextToken.current });
      },
    );
  }, []);

  return { notice, dismiss, run };
}

export function ObjectVerbNotice({
  editor,
  anchor,
  notice,
  onDismiss,
}: {
  editor: Editor;
  anchor: HTMLElement | null;
  notice: (EditorNotice & { token?: number }) | null;
  onDismiss: () => void;
}) {
  const rect = useAnchorRect(editor, anchor);
  const overlay = manuscriptOverlay(editor);
  if (!notice || !rect || !overlay || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="meridian-verb-notice"
      style={{ top: rect.top + NOTICE_OFFSET_PX, left: rect.right - NOTICE_OFFSET_PX }}
    >
      <EditorNoticePill notice={notice} noticeKey={notice.token} onDismiss={onDismiss} />
    </div>,
    overlay,
  );
}

const NOTICE_OFFSET_PX = 10;
