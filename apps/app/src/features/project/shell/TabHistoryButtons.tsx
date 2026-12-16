import { t } from "@lingui/core/macro";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useEffect, useRef } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useLiveTabs } from "@/client/project-shell/live-tabs";
import {
  type DocumentHistoryEntry,
  goBackDocument,
  goForwardDocument,
  type ShownDocument,
  useDocumentHistory,
} from "@/client/project-shell/store";
import { IconButton } from "@/components/ui/icon-button";
import { onApplePlatform, shortcutLabel } from "@/lib/shortcut-label";
import { useOpenInEditor } from "../context/open-project-document";
import type { OpenContextRoute } from "../routing/ProjectNavigationContext";
import { useOpenInMain } from "../routing/use-open-document-in-editor";
import { useOptionalShowEditorRecents } from "../side/SideView";

export function TabHistoryButtons({
  projectId,
  open,
  active,
}: {
  projectId: string;
  open: OpenContextRoute;
  active: boolean;
}) {
  const accountId = useAccountId();
  const { tabs } = useLiveTabs().lanes.document;
  const { canGoBack, canGoForward } = useDocumentHistory(accountId, projectId);
  const showEditorRecents = useOptionalShowEditorRecents();
  const openInMain = useOpenInMain(projectId, open);
  const openProjectDocument = useOpenInEditor(projectId);

  const openDocumentTarget = (target: ShownDocument) => {
    const openTab = tabs.find((tab) => tab.document.documentId === target.documentId);
    if (openTab) {
      void openInMain(openTab.document, { replace: true });
      return;
    }
    void openProjectDocument({
      documentId: target.documentId,
      ...(target.workId ? { workId: target.workId } : {}),
      ...(target.mount ? { mount: target.mount } : {}),
      to: "main",
      replace: true,
    });
  };

  const applyEntry = (entry: DocumentHistoryEntry | null) => {
    if (!entry) return;
    if (entry.kind === "document") {
      openDocumentTarget(entry.document);
    } else {
      showEditorRecents?.({ replace: true });
    }
  };

  return (
    <HistoryButtons
      active={active}
      canGoBack={canGoBack}
      canGoForward={canGoForward}
      onBack={() => applyEntry(goBackDocument(accountId, projectId))}
      onForward={() => applyEntry(goForwardDocument(accountId, projectId))}
    />
  );
}

export function SideHistoryButtons({ projectId, active }: { projectId: string; active: boolean }) {
  const accountId = useAccountId();
  const { canGoBack, canGoForward } = useDocumentHistory(accountId, projectId);

  return (
    <HistoryButtons
      active={active}
      canGoBack={canGoBack}
      canGoForward={canGoForward}
      onBack={() => void goBackDocument(accountId, projectId)}
      onForward={() => void goForwardDocument(accountId, projectId)}
    />
  );
}

function HistoryButtons({
  active,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
}: {
  active: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
}) {
  const latest = useRef({ canGoBack, canGoForward, onBack, onForward });
  latest.current = { canGoBack, canGoForward, onBack, onForward };

  useEffect(() => {
    if (!active) return;
    function onKeyDown(event: KeyboardEvent) {
      const mod = onApplePlatform()
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey;
      if (!mod || event.altKey || event.shiftKey) return;
      if (event.key !== "[" && event.key !== "]") return;
      if (isTextFieldOutsideEditor(event.target)) return;
      if (event.key === "[") {
        if (!latest.current.canGoBack) return;
        event.preventDefault();
        latest.current.onBack();
      } else {
        if (!latest.current.canGoForward) return;
        event.preventDefault();
        latest.current.onForward();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);

  const backShortcut = shortcutLabel("Mod+[");
  const forwardShortcut = shortcutLabel("Mod+]");
  const keyPrefix = onApplePlatform() ? "Meta" : "Control";

  return (
    <>
      <HistoryButton
        label={t`Back`}
        shortcut={backShortcut}
        ariaKeyShortcuts={`${keyPrefix}+[`}
        disabledReason={canGoBack ? null : t`No earlier document to return to.`}
        onPress={onBack}
      >
        <ArrowLeft aria-hidden />
      </HistoryButton>
      <HistoryButton
        label={t`Forward`}
        shortcut={forwardShortcut}
        ariaKeyShortcuts={`${keyPrefix}+]`}
        disabledReason={canGoForward ? null : t`Nothing to go forward to.`}
        onPress={onForward}
      >
        <ArrowRight aria-hidden />
      </HistoryButton>
    </>
  );
}

function isTextFieldOutsideEditor(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest(".meridian-editor")) return false;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;
}

function HistoryButton({
  label,
  shortcut,
  ariaKeyShortcuts,
  disabledReason,
  onPress,
  children,
}: {
  label: string;
  shortcut: string;
  ariaKeyShortcuts: string;
  disabledReason: string | null;
  onPress: () => void;
  children: React.ReactNode;
}) {
  const blocked = Boolean(disabledReason);
  return (
    <IconButton
      type="button"
      variant="ghost"
      size="xs"
      label={label}
      aria-keyshortcuts={ariaKeyShortcuts}
      aria-disabled={blocked || undefined}
      tooltipSide="right"
      tooltipContentProps={{ className: "max-w-56" }}
      tooltip={
        <div className="space-y-0.5">
          <span className="inline-flex items-center gap-2">
            <span>{label}</span>
            <kbd className="rounded-sm border border-current px-1 font-mono text-[0.7rem] leading-tight">
              {shortcut}
            </kbd>
          </span>
          {disabledReason ? (
            <span className="block text-background/70">{disabledReason}</span>
          ) : null}
        </div>
      }
      onClick={(event) => {
        if (blocked) {
          event.preventDefault();
          return;
        }
        onPress();
      }}
    >
      {children}
    </IconButton>
  );
}
