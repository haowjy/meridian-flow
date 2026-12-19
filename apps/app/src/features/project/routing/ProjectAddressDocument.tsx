import { contextOwner, type DocumentAddressResult } from "@meridian/contracts/protocol";
import { type Dispatch, type SetStateAction, useEffect, useRef } from "react";
import {
  openDocumentFromFile,
  treeFileFromCatalogEntry,
} from "@/client/project-shell/open-document-from-file";
import type { TreeFile } from "@/core/project-tree/tree-view";
import type { AddressedDocument } from "../context/route-document-owner";
import { canonicalDocumentAddress } from "./document-address-canonical";
import type { ProjectRouteIssue } from "./ProjectRouteBoundary";
import { type ProjectAddress, projectAddressHref } from "./project-address";
import type { createProjectNavigation } from "./project-navigation";
import { type SpaceKeys, useSpaceKeys } from "./space-keys";

export type AddressAdmission = {
  key: string;
  documentId: string;
  href: string;
  issue: ProjectRouteIssue | undefined;
};

export function addressedDocument(
  address: ProjectAddress,
  result: DocumentAddressResult | undefined,
  localFile: TreeFile | undefined,
  draftOnly = false,
): AddressedDocument | null {
  if (!result || result.kind === "unavailable") return null;
  const canonical = canonicalDocumentAddress(address, result.document.entry);
  if (!canonical) return null;
  const document = result.document.entry;
  const scope = document.scope;
  const tab = openDocumentFromFile(
    canonical.destination.scheme,
    localFile ?? treeFileFromCatalogEntry(document),
    contextOwner(
      scope.kind === "work" ? scope.workId : undefined,
      scope.kind === "lineage" ? scope.rootThreadId : undefined,
    ),
  );
  return { document: tab, draftOnly };
}

export function canonicalAddressIssue(
  address: ProjectAddress,
  href: string,
  result: DocumentAddressResult | undefined,
  keys: SpaceKeys,
): ProjectRouteIssue | undefined {
  if (!result || result.kind === "unavailable") return "loading";
  const canonical = canonicalDocumentAddress(address, result.document.entry);
  if (!canonical) return "unavailable";
  return projectAddressHref(canonical, keys) === href ? undefined : "loading";
}

export function ProjectAddressDocument({
  href,
  entryKey,
  address,
  result,
  draftItemKey,
  workId,
  navigation,
  onAdmission,
}: {
  href: string;
  entryKey: string;
  address: ProjectAddress;
  result: DocumentAddressResult | undefined;
  draftItemKey?: string;
  workId: string | null;
  navigation: ReturnType<typeof createProjectNavigation> | null;
  onAdmission: Dispatch<SetStateAction<AddressAdmission | null>>;
}) {
  const keys = useSpaceKeys();
  const admissionInput = useRef({ address, result, draftItemKey, keys });
  admissionInput.current = { address, result, draftItemKey, keys };
  const admissionFingerprint = JSON.stringify({ result, draftItemKey });
  useEffect(() => {
    const { address, result, draftItemKey, keys } = admissionInput.current;
    if (!workId || !navigation || !result || result.kind === "unavailable") return;
    const ticket = navigation.captureForEntry(entryKey);
    if (!ticket) return;
    const identity = { href, key: entryKey, documentId: result.document.documentId };
    const publish = (issue: ProjectRouteIssue | undefined) => onAdmission({ ...identity, issue });
    const canonical = canonicalDocumentAddress(address, result.document.entry);
    if (!canonical) return;
    if (draftItemKey) {
      const next = { ...canonical, itemKey: draftItemKey };
      if (projectAddressHref(next, keys) !== href) void navigation.replaceIfCurrent(ticket, next);
      return;
    }
    if (projectAddressHref(canonical, keys) === href) return;
    let current = true;
    publish("loading");
    void navigation.replaceIfCurrent(ticket, canonical).then(
      (replacement) => {
        if (current && replacement.kind === "failed" && navigation.isCurrent(replacement.ticket))
          publish("error");
      },
      () => {
        if (current && navigation.isCurrent(ticket)) publish("error");
      },
    );
    return () => {
      current = false;
    };
  }, [href, entryKey, admissionFingerprint, workId, navigation, onAdmission]);
  return null;
}
