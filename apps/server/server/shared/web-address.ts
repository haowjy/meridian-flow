import type { JsonValue } from "@meridian/contracts/threads";

export function canonicalWebAddress(address: string): string | null {
  if (/[\s\\\p{Cc}]/u.test(address)) return null;
  const url = URL.parse(address);
  if (
    !url ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password
  )
    return null;
  url.hash = "";
  return url.href;
}

const closingBracket = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);

function trimTextAddress(candidate: string): string {
  const expectedClosers: string[] = [];
  let end = 0;
  for (let i = 0; i < candidate.length; i++) {
    const char = candidate[i];
    const closer = closingBracket.get(char);
    if (closer) expectedClosers.push(closer);
    else if (char === expectedClosers.at(-1)) expectedClosers.pop();
    else if (".,;:!?)]}".includes(char)) continue;
    end = i + 1;
  }
  return candidate.slice(0, end);
}

export function addressesInText(text: string): string[] {
  const urls: string[] = [];
  for (const [candidate] of text.matchAll(
    /https?:\/\/[^\s<>"'`。，、；：！？（）【】「」『』《》“”‘’]+/giu,
  )) {
    const canonical = canonicalWebAddress(trimTextAddress(candidate));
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
