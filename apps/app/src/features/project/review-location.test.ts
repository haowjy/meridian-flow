import { PROJECT_CONTEXT_TREE_SCHEMES } from "@meridian/contracts/protocol";
import { expect, it } from "vitest";
import { openDocumentFromDraftGroup } from "./context/open-document-from-draft";

it.each(PROJECT_CONTEXT_TREE_SCHEMES)(
  "keeps a %s review's scheme on its draft-only document",
  (scheme) => {
    const target = { documentId: "hero", contextLocation: { scheme, path: "/characters/Hero" } };
    expect(openDocumentFromDraftGroup(target)).toMatchObject({
      scheme,
      path: "/characters/Hero",
    });
  },
);
