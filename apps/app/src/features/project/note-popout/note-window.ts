import { useEffect, useRef, useState } from "react";

const WINDOW_WIDTH = 520;
const WINDOW_HEIGHT = 760;

type DocumentPictureInPicture = {
  requestWindow(options: { width: number; height: number }): Promise<Window>;
};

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

// Document Picture-in-Picture (Chromium) gives a window without an address bar; a plain popup
// always shows one, so it is only the fallback.
async function openBareWindow(name: string): Promise<Window | null> {
  const pip = (window as { documentPictureInPicture?: DocumentPictureInPicture })
    .documentPictureInPicture;
  if (pip) {
    try {
      return await pip.requestWindow({ width: WINDOW_WIDTH, height: WINDOW_HEIGHT });
    } catch {
      // Lost the click's user activation, or the browser refused: use a popup.
    }
  }
  return window.open("", name, `popup,width=${WINDOW_WIDTH},height=${WINDOW_HEIGHT}`);
}

/**
 * Opens a bare window and returns a node in its body to portal into. The window shares this tab's
 * React tree, so the note keeps its live document; styles and the theme follow the main window,
 * including Vite's injected dev styles.
 */
export function useNoteWindow(name: string | null, title: string, onClosed: () => void) {
  const [mount, setMount] = useState<HTMLElement | null>(null);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  useEffect(() => {
    if (!name) return;
    let disposed = false;
    let teardown: (() => void) | null = null;

    void openBareWindow(name).then((child) => {
      if (!child) {
        if (!disposed) onClosedRef.current();
        return;
      }
      if (disposed) {
        child.close();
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

      teardown = () => {
        headObserver.disconnect();
        rootObserver.disconnect();
        child.removeEventListener("pagehide", handleChildClose);
        window.removeEventListener("pagehide", handleMainUnload);
        if (!child.closed) child.close();
      };
    });

    return () => {
      disposed = true;
      teardown?.();
      setMount(null);
    };
  }, [name]);

  useEffect(() => {
    if (mount) mount.ownerDocument.title = title;
  }, [mount, title]);

  return mount;
}
