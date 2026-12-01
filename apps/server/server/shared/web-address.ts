import type { JsonValue } from "@meridian/contracts/threads";

export function canonicalWebAddress(address: string): string | null {
  const clean = address.split("#", 1)[0];
  const parts = /^(https?):\/\/([^/?]+)(.*)$/i.exec(clean);
  if (!parts || /[\s\\]/u.test(clean)) return null;
  for (let index = 0; index < clean.length; index++) {
    const code = clean.charCodeAt(index);
    if (code < 32 || code === 127) return null;
  }
  const [, scheme, authority, suffix] = parts;
  if (authority.includes("@") || !URL.canParse(clean)) return null;
  return `${scheme.toLowerCase()}://${authority.toLowerCase()}${suffix}`;
}

export function addressesInText(text: string): string[] {
  const urls: string[] = [];
  for (const { 0: candidate, index } of text.matchAll(/https?:\/\/[^\s<>"`]+/gi)) {
    let address = candidate;
    const opener = text[index - 1];
    if (opener === "(") {
      let parens = 0;
      for (let i = 0; i < address.length; i++) {
        if (address[i] === "\\") {
          i++;
          continue;
        }
        if (address[i] === "(") parens++;
        if (address[i] === ")" && --parens < 0) {
          address = address.slice(0, i).replace(/\\([()])/g, "$1");
          break;
        }
      }
    } else if (opener === "'") {
      address = address.split("'", 1)[0];
    }
    const canonical = canonicalWebAddress(address);
    if (canonical) urls.push(canonical);
  }
  return urls;
}

export function addressesInReply(reply: JsonValue): string[] {
  const pending = [reply];
  const addresses: string[] = [];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") {
      for (const address of addressesInText(value)) addresses.push(address);
    } else if (value && typeof value === "object") {
      for (const child of Object.values(value)) pending.push(child);
    }
  }
  return addresses;
}
