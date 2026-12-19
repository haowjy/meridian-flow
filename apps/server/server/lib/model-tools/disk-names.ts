import { entrySegment, idHex, readSegment } from "@meridian/contracts/protocol";

/** A prose document is spelled with `.md` on disk, as export spells it; other kinds keep their name. */
export function diskNameOf(name: string, prose: boolean): string {
  return prose && !/\.md$/i.test(name) ? `${name}.md` : name;
}

/**
 * Disk names for one folder's entries, from the tree alone so every sandbox and mini-bash spells
 * them alike. A twin's `~id` is dropped unless two entries would share a disk name: prose `report`
 * is `report.md`, so a text twin `report` keeps its plain name and the program that wrote it finds
 * it. Any collision that survives keeping Space segments (e.g. prose `report` beside a literal
 * entry `report.md`, or root `AGENTS` beside `AGENTS.md`) is broken uniformly by appending each
 * entry's id prefix before `.md`.
 */
export function diskNamesOf(
  entries: readonly { segment: string; id: string | undefined; prose: boolean }[],
): string[] {
  const baseNames = entries.map(({ segment, id }) => {
    const { name, suffix } = readSegment(segment);
    // A literal name may end in `~abcd`: only a suffix naming this entry's id is a twin's.
    const bare = suffix !== undefined && id !== undefined && idHex(id).startsWith(suffix);
    return bare ? name : segment;
  });
  const countOf = (list: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const name of list) counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts;
  };
  let names = entries.map(({ prose }, i) => diskNameOf(baseNames[i] as string, prose));
  let counts = countOf(names);
  names = entries.map(({ segment, prose }, i) =>
    (counts.get(names[i] as string) ?? 0) > 1 ? diskNameOf(segment, prose) : (names[i] as string),
  );
  for (let width = 4; width <= 32; width += 4) {
    counts = countOf(names);
    let collided = false;
    names = entries.map(({ id, prose }, i) => {
      const current = names[i] as string;
      if ((counts.get(current) ?? 0) <= 1) return current;
      collided = true;
      const hex = id !== undefined ? idHex(id).slice(0, width) : String(i);
      return diskNameOf(entrySegment(baseNames[i] as string, hex), prose);
    });
    if (!collided) break;
  }
  return names;
}
