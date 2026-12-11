import { useEffect, useRef, useState } from "react";

const WINDOW_FEATURES = "popup,width=520,height=760";

function copyStyles(from: Document, to: Document): void {
  to.head.replaceChildren(
    ...Array.from(from.head.querySelectorAll('link[rel="stylesheet"], style'), (node) =>
      node.cloneNode(true),
    ),
  );
}

function copyRootAttributes(from: Document, to: Document): void {
  for (const attr of Array.from(from.documentElement.attributes)) {
    to.documentElement.setAttribute(attr.name, attr.value);
  }
  to.body.className = from.body.className;
}

/**
 * Opens (or reuses) a bare popup window and returns a node in its body to portal into. The window
 * shares this tab's React tree, so the note keeps its live document; styles and the theme follow
 * the main window, including Vite's injected dev styles.
 */
export function useNoteWindow(name: string | null, title: string, onClosed: () => void) {
  const [mount, setMount] = useState<HTMLElement | null>(null);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  useEffect(() => {
    if (!name) return;
    const child = window.open("", name, WINDOW_FEATURES);
    if (!child) {
      onClosedRef.current();
      return;
    }
    const doc = child.document;
    copyStyles(document, doc);
    copyRootAttributes(document, doc);
    const node = doc.createElement("div");
    node.className = "h-full";
    doc.body.replaceChildren(node);
    doc.documentElement.style.height = "100%";
    doc.body.style.height = "100%";
    doc.body.style.margin = "0";
    setMount(node);

    const headObserver = new MutationObserver(() => copyStyles(document, doc));
    headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
    const rootObserver = new MutationObserver(() => copyRootAttributes(document, doc));
    rootObserver.observe(document.documentElement, { attributes: true });
    rootObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });

    // pagehide fires when the writer closes the window; the main tab's own unload closes it too.
    const handleChildClose = () => onClosedRef.current();
    const handleMainUnload = () => child.close();
    child.addEventListener("pagehide", handleChildClose);
    window.addEventListener("pagehide", handleMainUnload);
    child.focus();

    return () => {
      headObserver.disconnect();
      rootObserver.disconnect();
      child.removeEventListener("pagehide", handleChildClose);
      window.removeEventListener("pagehide", handleMainUnload);
      setMount(null);
      if (!child.closed) child.close();
    };
  }, [name]);

  useEffect(() => {
    if (mount) mount.ownerDocument.title = title;
  }, [mount, title]);

  return mount;
}
