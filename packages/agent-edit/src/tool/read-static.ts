import { freshPeerId, RoomDocs } from "@meridian/document-model";
import { shapeSchemaOf } from "@meridian/loro-prosemirror";
import { markdownSourceBlocks } from "@meridian/markup";
import type { Schema } from "prosemirror-model";
import { parseDocumentAddress } from "../document-address.js";
import { LoroDocument } from "../model/loro-model.js";
import { renderRead, selectReadBlocks } from "../view/document-renderer.js";
import type { DocumentView } from "../view/document-view.js";
import type { ReadCommand } from "./command-schema.js";
import { toOutcome } from "./response-format.js";
import type { WriteOutcome } from "./types.js";
import { errorResponse, readSuccess } from "./write-helpers.js";

export function readStaticMarkdown(
  { schema, view }: { schema: Schema; view: DocumentView },
  markdown: string,
  command: ReadCommand,
  options: { find?: string; openingChars?: number } = {},
): WriteOutcome {
  const address = parseDocumentAddress(command.path, command.documentId);
  if (!address.ok)
    return toOutcome(
      view.name,
      "read",
      errorResponse("invalid_write", address.message, command.path),
    );
  const docs = RoomDocs.create(shapeSchemaOf(schema), freshPeerId());
  try {
    const handle = new LoroDocument(docs, schema);
    const spans = markdownSourceBlocks(markdown);
    // Only positions and headings enter the document. Serializing parsed nodes would rewrite
    // external Markdown (e.g. pipe tables and bare URLs) into Flow's document dialect.
    const blocks = spans.map(({ heading }, index) =>
      schema.node(
        "paragraph",
        { id: `s${index}`, level: heading?.level ?? null },
        heading?.label ? schema.text(heading.label) : undefined,
      ),
    );
    handle.insertBlocks(null, { blocks });
    const selection = selectReadBlocks(view, handle, command, address);
    if (!selection.ok)
      return toOutcome(
        view.name,
        "read",
        errorResponse(
          selection.code,
          selection.message,
          address.filePath,
          selection.documentBlocks,
        ),
        command.path,
      );

    const bodies = spans.map(({ start, end }) => markdown.slice(start, end));
    const find = options.find?.toLowerCase();
    if (find !== undefined) {
      const matches = new Set(
        selection.projected.filter((_, i) => bodies[i].toLowerCase().includes(find)),
      );
      if (!matches.size)
        return toOutcome(
          view.name,
          "read",
          errorResponse(
            "not_found",
            "No Markdown blocks match that text.",
            address.filePath,
            blocks.length,
          ),
          command.path,
        );
      selection.selected = selection.selected.filter((block) => matches.has(block));
    }
    const source = {
      serializeBlockBodies: () =>
        bodies.map((body, index) => ({
          body,
          open: "",
          gap: index > 0 ? markdown.slice(spans[index - 1].end, spans[index].start) : "",
        })),
    };
    const blockNumbers = new Map(selection.projected.map(({ key }, index) => [key, index + 1]));
    const format = command.format === "outline" ? "outline" : "full";
    const rendered = renderRead(view, selection, source, format);
    const { openingChars } = options;
    if (format === "outline" && openingChars !== undefined) {
      const headings = spans.flatMap(({ heading }, index) => (heading ? [index] : []));
      const end = headings[1] ?? spans.length;
      let length = 0;
      const opening = selection.projected.slice(0, end).filter((_, i) => {
        length += bodies[i].length + 2;
        return length <= openingChars;
      });
      if (rendered.format === "outline") {
        rendered.blocks.push(
          ...renderRead(view, { ...selection, selected: opening }, source, "full").blocks,
        );
      } else {
        rendered.format = "outline";
        rendered.blocks = renderRead(
          view,
          { ...selection, selected: opening },
          source,
          "full",
        ).blocks;
      }
    }
    for (const block of rendered.blocks) block.number = blockNumbers.get(block.blockId);
    return toOutcome(view.name, "read", readSuccess(rendered), command.path);
  } finally {
    docs.free();
  }
}
