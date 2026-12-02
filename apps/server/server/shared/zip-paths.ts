import { numberedName } from "@meridian/contracts/protocol";

export function portableName(name: string): string {
  const nfc = name.normalize("NFC");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ZIP names must exclude filesystem control bytes.
  const safe = nfc.replace(/[\x00-\x1f<>:"/\\|?*]/g, "_").replace(/[. ]+$/, "");
  return !safe || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safe) ? `_${safe}` : safe;
}

export function zipSiblingNames(
  entries: readonly { name: string; kind: "file" | "folder" }[],
  reserved: readonly string[] = [],
): string[] {
  const normalize = (name: string) => name.toLocaleLowerCase("en-US").normalize("NFC");
  const taken = new Set(reserved.map(normalize));
  const claim = (name: string) => {
    const clash = normalize(name);
    return !taken.has(clash) && Boolean(taken.add(clash));
  };
  const names = entries.map(({ name }) => portableName(name));
  const own = names.map((name) => (claim(name) ? name : null));
  return entries.map(({ kind }, index) => {
    const name = names[index];
    let filename = own[index];
    for (let n = 2; !filename; n++) {
      const candidate = numberedName(name, n, kind);
      if (claim(candidate)) filename = candidate;
    }
    return filename;
  });
}
