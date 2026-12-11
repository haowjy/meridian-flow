import type { DraftId } from "@meridian/contracts";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { RoomDocs } from "@meridian/document-model";
import { useEffect, useId, useState } from "react";
import { useOptionalDocumentSessionRegistry } from "@/client/account/account-context";
import type { ReviewMode } from "./review-mode";

export type ReviewAgainst =
  | { kind: "live" }
  | { kind: "draft"; draftId: string }
  | { kind: "file"; documentId: string };

export type ReviewReference =
  | { kind: "live" }
  | (Exclude<ReviewAgainst, { kind: "live" }> & { docs: RoomDocs | null });

export function referenceOf(target: string): ReviewAgainst {
  if (target === "live") return { kind: "live" };
  if (target.startsWith("file:")) return { kind: "file", documentId: target.slice(5) };
  return { kind: "draft", draftId: target };
}

export function useReviewReference(mode: ReviewMode | null): ReviewReference | null {
  const registry = useOptionalDocumentSessionRegistry();
  const host = useId();
  const [docs, setDocs] = useState<{ key: string; docs: RoomDocs } | null>(null);
  const target = mode ? referenceOf(mode.target) : null;
  const room =
    !mode || !target || target.kind === "live"
      ? null
      : target.kind === "draft"
        ? { documentId: mode.documentId, draftId: target.draftId }
        : {
            documentId: target.documentId,
            draftId: mode.draftId,
          };
  const projectId = mode?.projectId ?? null;
  const documentId = room?.documentId ?? null;
  const draftId = room?.draftId;
  const key = documentId ? `${documentId}:${draftId ?? "live"}` : null;
  useEffect(() => {
    if (!registry || !projectId || !documentId || !key) return;
    let cancelled = false;
    let retained = false;
    const owner = `review-reference:${host}:${key}`;
    void registry.ensureReady().then(() => {
      if (cancelled) return;
      const lease = registry.admit(
        projectId as ProjectId,
        documentId as DocumentId,
        draftId as DraftId | undefined,
      );
      registry.retain(owner, [lease]);
      retained = true;
      setDocs({ key, docs: registry.get(lease).docs });
    });
    return () => {
      cancelled = true;
      if (retained) registry.release(owner);
    };
  }, [registry, host, projectId, documentId, draftId, key]);
  if (!target) return null;
  if (target.kind === "live") return target;
  const held = docs?.key === key ? docs.docs : null;
  return { ...target, docs: held };
}
