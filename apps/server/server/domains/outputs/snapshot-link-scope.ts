import { parseLinkRef, type SpelledHref, splitDocumentHrefSuffix } from "@meridian/contracts";
import type { DocumentLinkScope } from "@meridian/markup";

type ItemKeys = ReadonlyMap<string, string>;

export class SnapshotLinkScope implements DocumentLinkScope {
  excludedLinkCount = 0;

  constructor(
    private readonly documents: ItemKeys,
    private readonly assets: ItemKeys,
    private readonly settledAheads: ReadonlyMap<string, string>,
  ) {}

  spellLink(attrs: { href: string; ref: string | null }): SpelledHref {
    return this.spell(attrs.href, attrs.ref, false);
  }

  spellSource(attrs: { src: string; ref: string | null }): SpelledHref {
    return this.spell(attrs.src, attrs.ref, true);
  }

  private spell(href: string, storedRef: string | null, embed: boolean): SpelledHref {
    if (href.startsWith("asset:")) {
      const { path, suffix } = splitDocumentHrefSuffix(href.slice("asset:".length));
      return this.item(path, suffix, true);
    }
    if (storedRef !== null) {
      const ref = parseLinkRef(storedRef);
      const id =
        ref?.kind === "doc"
          ? ref.documentId
          : ref?.kind === "ahead"
            ? this.settledAheads.get(ref.aheadId)
            : undefined;
      return id ? this.item(id, splitDocumentHrefSuffix(href).suffix, embed) : this.exclude();
    }
    if (/^https?:\/\//i.test(href) || (!embed && /^(#|mailto:)/i.test(href)))
      return { href, address: null };
    return this.exclude();
  }

  private item(id: string, suffix: string, assetOnly: boolean): SpelledHref {
    const asset = this.assets.get(id);
    const key = asset ?? (assetOnly ? undefined : this.documents.get(id));
    if (!key) return this.exclude();
    // The reader resolves these against the current item's API URL, not its own page.
    const fragment = suffix.indexOf("#");
    const anchor = fragment < 0 ? "" : suffix.slice(fragment);
    const href = `../${asset ? "assets" : "items"}/${key}${anchor}`;
    return { href, address: href };
  }

  private exclude(): SpelledHref {
    this.excludedLinkCount++;
    return { href: "#", address: null };
  }
}
