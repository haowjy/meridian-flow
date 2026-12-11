import { t } from "@lingui/core/macro";
import { parseLinkRef, resolveDocumentHref } from "@meridian/contracts";
import type { QueryClient } from "@tanstack/react-query";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { getProjectDocumentRead } from "@/client/api/projects-api";
import type { ReferenceMediaSlot } from "@/core/editor/extensions/meridian-extensions";
import { fileBadge } from "@/lib/file-type-label";
import {
  attachmentKeyForDocument,
  classifyAttachmentMedia,
  isUploadUri,
  setLinkedHover,
} from "./attachment-model";
import { getLocalUploadPreview } from "./upload-preview-cache";

const SVG_NS = "http://www.w3.org/2000/svg";

function createSvgIcon(paths: readonly string[], className: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function createImagePlaceholder(): SVGSVGElement {
  const svg = createSvgIcon(
    ["M21 15l-3.086-3.086a2 2 0 0 0-2.828 0L6 21"],
    "size-2.5 text-muted-foreground",
  );
  const rect = document.createElementNS(SVG_NS, "rect");
  rect.setAttribute("width", "18");
  rect.setAttribute("height", "18");
  rect.setAttribute("x", "3");
  rect.setAttribute("y", "3");
  rect.setAttribute("rx", "2");
  rect.setAttribute("ry", "2");
  svg.appendChild(rect);
  const circle = document.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", "9");
  circle.setAttribute("cy", "9");
  circle.setAttribute("r", "2");
  svg.appendChild(circle);
  return svg;
}

function createCloseIcon(): SVGSVGElement {
  return createSvgIcon(["M18 6 6 18", "m6 6 12 12"], "size-2.5");
}

function isComposerUploadNode(node: ProseMirrorNode): boolean {
  const href = typeof node.attrs.href === "string" ? node.attrs.href : "";
  const resolved = href ? resolveDocumentHref(href, null) : null;
  const parsedRef = parseLinkRef(node.attrs.ref);
  return Boolean(resolved && parsedRef?.kind === "doc" && isUploadUri(resolved.uri));
}

function readUploadAttrs(node: ProseMirrorNode) {
  const href = String(node.attrs.href ?? "");
  const parsedRef = parseLinkRef(node.attrs.ref);
  const resolved = resolveDocumentHref(href, null);
  const label = String(node.attrs.label ?? "") || (resolved?.uri ?? href);
  const documentId = parsedRef?.kind === "doc" ? parsedRef.documentId : "";
  const media = classifyAttachmentMedia({
    name: label,
    imageCapable: Boolean(node.attrs.imageCapable),
  });
  return { documentId, label, media };
}

export function createComposerUploadMediaSlot(input: {
  queryClient: QueryClient;
  projectId: () => string | null;
}): ReferenceMediaSlot {
  return {
    matches: isComposerUploadNode,
    mount({ editor, node, getPos, chip }) {
      let current = node;
      let destroyed = false;
      let currentKey: string | null = null;
      let loadGeneration = 0;

      const wrapper = document.createElement("span");
      wrapper.setAttribute("data-link-chip-media", "");

      chip.className =
        "inline-flex min-w-0 items-center gap-[0.25em] rounded-[var(--radius-sm)] text-inherit no-underline";
      chip.tabIndex = 0;

      const mediaHost = document.createElement("span");
      const labelEl = document.createElement("span");
      labelEl.className = "min-w-0 truncate";
      chip.append(mediaHost, labelEl);
      wrapper.appendChild(chip);

      let removeButton: HTMLButtonElement | null = null;
      if (editor.isEditable) {
        removeButton = document.createElement("button");
        removeButton.type = "button";
        removeButton.className =
          "focus-ring inline-flex size-[1em] shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-muted-foreground transition-colors hover:bg-ink-fill-strong hover:text-foreground";
        removeButton.appendChild(createCloseIcon());
        removeButton.addEventListener("mousedown", (event) => event.preventDefault());
        removeButton.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          const position = getPos();
          if (
            position === undefined ||
            editor.isDestroyed ||
            !editor.isEditable ||
            !editor.state.doc.nodeAt(position)?.eq(current)
          )
            return;
          if (currentKey) setLinkedHover(editor.view.dom, currentKey, false);
          editor.view.dispatch(editor.state.tr.delete(position, position + current.nodeSize));
          editor.commands.focus(undefined, { scrollIntoView: false });
        });
        wrapper.appendChild(removeButton);
      }

      const onMouseEnter = () => {
        if (currentKey) setLinkedHover(wrapper, currentKey, true);
      };
      const onMouseLeave = () => {
        if (currentKey) setLinkedHover(wrapper, currentKey, false);
      };
      wrapper.addEventListener("mouseenter", onMouseEnter);
      wrapper.addEventListener("mouseleave", onMouseLeave);

      const renderThumbnail = (src: string, onError?: () => void) => {
        const img = document.createElement("img");
        img.src = src;
        img.alt = "";
        img.draggable = false;
        img.className = "block size-full object-cover";
        if (onError) img.addEventListener("error", onError, { once: true });
        mediaHost.replaceChildren(img);
      };

      const renderMedia = (next: ProseMirrorNode) => {
        const { documentId, label, media } = readUploadAttrs(next);
        const nextKey = documentId ? attachmentKeyForDocument(documentId) : null;
        if (currentKey && currentKey !== nextKey) {
          setLinkedHover(wrapper, currentKey, false);
        }
        currentKey = nextKey;
        if (nextKey) wrapper.setAttribute("data-attachment-key", nextKey);
        else wrapper.removeAttribute("data-attachment-key");
        if (removeButton) removeButton.setAttribute("aria-label", t`Remove ${label}`);

        const gen = ++loadGeneration;
        if (!media.isImage) {
          const badge = fileBadge(label, media.fileType);
          const tone =
            badge.tone === "pdf"
              ? "bg-destructive-tint text-destructive"
              : badge.tone === "docx"
                ? "bg-[color-mix(in_oklab,var(--color-primary)_14%,transparent)] text-jade-text"
                : "bg-ink-fill-strong text-muted-foreground";
          mediaHost.className = `inline-flex h-[1em] min-w-[1em] shrink-0 items-center justify-center overflow-hidden rounded-[3px] px-0.5 text-[7px] font-bold leading-none tracking-tight [contain:layout] ${tone}`;
          mediaHost.setAttribute("aria-hidden", "true");
          mediaHost.textContent = badge.label;
          return;
        }

        mediaHost.className =
          "relative inline-flex size-[1em] shrink-0 items-center justify-center overflow-hidden rounded-[3px] bg-ink-fill [contain:layout]";
        mediaHost.removeAttribute("aria-hidden");
        const localUrl = documentId ? getLocalUploadPreview(documentId) : null;
        if (localUrl) {
          renderThumbnail(localUrl);
          return;
        }
        mediaHost.replaceChildren(createImagePlaceholder());
        const projectId = input.projectId();
        if (!projectId || !documentId) return;

        const fetchUrl = (force: boolean) => {
          const queryKey = ["projects", projectId, "context", "read", documentId] as const;
          void input.queryClient
            .fetchQuery({
              queryKey,
              queryFn: ({ signal }) => getProjectDocumentRead(projectId, documentId, { signal }),
              staleTime: force ? 0 : 60_000,
              gcTime: 5 * 60_000,
            })
            .then((result) => {
              if (destroyed || gen !== loadGeneration) return;
              const drawUrl = result.kind === "binary" ? (result.drawUrl ?? null) : null;
              if (!drawUrl) return;
              renderThumbnail(drawUrl, () => {
                if (destroyed || gen !== loadGeneration) return;
                if (!force) fetchUrl(true);
                else mediaHost.replaceChildren(createImagePlaceholder());
              });
            })
            .catch(() => {
              // Keep placeholder icon when thumbnail read fails (e.g. deleted upload).
            });
        };
        fetchUrl(false);
      };

      renderMedia(node);

      return {
        wrapper,
        labelEl,
        update(updatedNode) {
          current = updatedNode;
          renderMedia(updatedNode);
          return true;
        },
        destroy() {
          destroyed = true;
          wrapper.removeEventListener("mouseenter", onMouseEnter);
          wrapper.removeEventListener("mouseleave", onMouseLeave);
          if (currentKey) setLinkedHover(wrapper, currentKey, false);
        },
      };
    },
  };
}
