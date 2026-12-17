import { Trans } from "@lingui/react/macro";
import type { Editor } from "@tiptap/core";
import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { PaneDropOverlay } from "@/components/app/PaneDropOverlay";
import {
  type ImageIngressStatus,
  imageIngressStatus as ingressStatusStore,
} from "@/core/editor/images";
import { EditorNoticePill } from "@/features/editor/chrome";

import "./image-ingress.css";

const IDLE: ImageIngressStatus = { dropActive: false, notice: null };

export function useImageIngressStatus(editor: Editor | null): ImageIngressStatus {
  const store = ingressStatusStore(editor);
  return useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    store?.getSnapshot ?? idleStatus,
    idleStatus,
  );
}

export function ImageIngressOverlay({ editor }: { editor: Editor }) {
  const store = ingressStatusStore(editor);
  const status = useImageIngressStatus(editor);
  const showDropHint = status.dropActive && editor.isEditable;
  const pane = showDropHint || status.notice ? editorPane(editor) : null;
  if (!pane) return null;

  return createPortal(
    <>
      {showDropHint ? (
        <PaneDropOverlay label={<Trans>Drop to insert</Trans>} overlayKind="files" />
      ) : null}
      {status.notice ? (
        <div className="meridian-image-refusal">
          <EditorNoticePill
            notice={{ tone: "failed", message: status.notice.message }}
            noticeKey={status.notice.token}
            onDismiss={() => store?.dismiss()}
          />
        </div>
      ) : null}
    </>,
    pane,
  );
}

function editorPane(editor: Editor): HTMLElement | null {
  if (editor.isDestroyed) return null;
  return editor.view.dom.closest<HTMLElement>("[data-stable-layout-scroll]");
}

function noSubscription(): () => void {
  return () => {};
}

function idleStatus(): ImageIngressStatus {
  return IDLE;
}
