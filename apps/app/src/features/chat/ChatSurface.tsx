import { Plural, Trans } from "@lingui/react/macro";
import { BookOpen, FileText, Folder, Paperclip, UploadCloud } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { PaneDropOverlay } from "@/components/app/PaneDropOverlay";

import { ChatColumn } from "./ChatColumn";
import type { ChatPaneDropIntent, ChatPaneDropState } from "./use-chat-pane-drop";

const ChatSurfaceBottomInsetContext = createContext(0);

export function useChatSurfaceBottomInset(): number {
  return useContext(ChatSurfaceBottomInsetContext);
}

export type ChatSurfaceProps = {
  title: string;
  surfaceRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
  footer?: ReactNode;
  /** Floats above the footer. */
  notice?: ReactNode;
  header?: ReactNode;
  drop?: ChatPaneDropState;
};

export function ChatSurface({
  title,
  surfaceRef,
  children,
  footer,
  notice,
  header,
  drop,
}: ChatSurfaceProps) {
  const hasFooter = Boolean(footer);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const [bottomInset, setBottomInset] = useState(0);

  useLayoutEffect(() => {
    const footerElement = footerRef.current;
    if (!hasFooter || !footerElement) {
      setBottomInset(0);
      return;
    }
    const sync = () => setBottomInset(Math.ceil(footerElement.getBoundingClientRect().height));
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(footerElement);
    return () => observer.disconnect();
  }, [hasFooter]);

  return (
    <div
      ref={surfaceRef}
      className="main-pane relative flex h-full w-full flex-col overflow-hidden"
      {...drop?.dropProps}
    >
      <h1 className="visually-hidden">{title}</h1>

      {header}

      <div className="relative flex min-h-0 flex-1 flex-col">
        <ChatSurfaceBottomInsetContext.Provider value={bottomInset}>
          {children}
        </ChatSurfaceBottomInsetContext.Provider>
      </div>

      {footer ? (
        <div ref={footerRef} className="pointer-events-none absolute inset-x-0 bottom-0">
          <ChatColumn>
            <div
              className="pt-3"
              style={{
                paddingBottom:
                  "calc(var(--mobile-keyboard-height, 0px) + max(env(safe-area-inset-bottom), 1.25rem))",
              }}
            >
              <div className="pointer-events-auto">
                {notice}
                {footer}
              </div>
            </div>
          </ChatColumn>
        </div>
      ) : null}

      {drop?.intent ? <ChatPaneDropOverlay intent={drop.intent} /> : null}
    </div>
  );
}

function ChatPaneDropOverlay({ intent }: { intent: ChatPaneDropIntent }) {
  const entryKind = intent.kind === "entries" ? intent.summary.kind : null;
  const count = intent.kind === "entries" ? intent.summary.count : 0;
  const icon =
    intent.kind === "files" ? (
      <UploadCloud className="size-8" />
    ) : intent.kind === "skill" ? (
      <BookOpen className="size-8" />
    ) : entryKind === "document" ? (
      <FileText className="size-8" />
    ) : entryKind === "folder" ? (
      <Folder className="size-8" />
    ) : (
      <Paperclip className="size-8" />
    );
  const label =
    intent.kind === "files" ? (
      <Trans>Drop to attach</Trans>
    ) : intent.kind === "skill" ? (
      <Trans>Add skill</Trans>
    ) : entryKind === "document" ? (
      <Plural value={count} one="Link document" other="Link # documents" />
    ) : entryKind === "folder" ? (
      <Plural value={count} one="Link folder" other="Link # folders" />
    ) : entryKind === "asset" ? (
      <Plural value={count} one="Link file" other="Link # files" />
    ) : (
      <Plural value={count} one="Link item" other="Link # items" />
    );
  return <PaneDropOverlay icon={icon} label={label} overlayKind={entryKind ?? intent.kind} />;
}
