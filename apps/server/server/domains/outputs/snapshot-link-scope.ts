import {
  type Address,
  classifyDocumentKind,
  parseLinkRef,
  resolveHref,
  type SpelledHref,
  splitDocumentHrefSuffix,
} from "@meridian/contracts";
import type { DocumentLinkScope } from "@meridian/markup";

export type SnapshotLinkTarget =
  | { kind: "document" | "asset"; key: string }
  | { kind: "unpublished" | "comment" | "note" };

type SnapshotLinkTargets = {
  linkTargets: ReadonlyMap<string, SnapshotLinkTarget>;
  settledAheads: ReadonlyMap<string, string>;
};

export class SnapshotLinkScope implements DocumentLinkScope {
  excludedLinkCount = 0;

  constructor(
    private readonly targets: SnapshotLinkTargets,
    private readonly holder: Address,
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
      return this.item(this.targets.linkTargets.get(path), suffix, true);
    }
    const ref = storedRef === null ? null : parseLinkRef(storedRef);
    const id =
      ref?.kind === "doc"
        ? ref.documentId
        : ref?.kind === "ahead"
          ? this.targets.settledAheads.get(ref.aheadId)
          : undefined;
    const target = id ? this.targets.linkTargets.get(id) : undefined;
    if (!embed) {
      const kind = target?.kind ?? classifyDocumentKind(resolveHref(href, this.holder)?.path ?? "");
      if (kind === "comment" || kind === "note") return { href: "", address: null, unwrap: true };
    }
    if (storedRef !== null) return this.item(target, splitDocumentHrefSuffix(href).suffix, embed);
    if (/^https?:\/\//i.test(href) || (!embed && /^(#|mailto:)/i.test(href)))
      return { href, address: null };
    return this.exclude();
  }

  private item(
    target: SnapshotLinkTarget | undefined,
    suffix: string,
    assetOnly: boolean,
  ): SpelledHref {
    if (target?.kind !== "asset" && (assetOnly || target?.kind !== "document"))
      return this.exclude();
    // The reader resolves these against the current item's API URL, not its own page.
    const fragment = suffix.indexOf("#");
    const anchor = fragment < 0 ? "" : suffix.slice(fragment);
    const href = `../${target.kind === "asset" ? "assets" : "items"}/${target.key}${anchor}`;
    return { href, address: href };
  }

  private exclude(): SpelledHref {
    this.excludedLinkCount++;
    return { href: "#", address: null };
  }
}
