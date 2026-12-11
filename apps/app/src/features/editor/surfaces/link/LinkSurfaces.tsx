import type { Editor } from "@tiptap/core";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";

import { LinkForm } from "./LinkForm";
import { LinkHint } from "./LinkHint";
import { LinkMenu } from "./LinkMenu";
import { useLinkSurface, useLinkSurfaceState } from "./useLinkSurface";
import "./link-surfaces.css";

export function LinkSurfaces({
  editor,
  catalog,
}: {
  editor: Editor;
  catalog?: ReferenceBrowserCatalog | null;
}) {
  const surface = useLinkSurface(editor);
  const { hint, hintDismissSeq, menu, form } = useLinkSurfaceState(editor);
  if (!surface) return null;

  return (
    <>
      <LinkHint editor={editor} hint={hint} dismissSeq={hintDismissSeq} />
      {menu ? <LinkMenu editor={editor} surface={surface} menu={menu} /> : null}
      {form ? <LinkForm editor={editor} surface={surface} form={form} catalog={catalog} /> : null}
    </>
  );
}
