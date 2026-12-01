import { getDocumentProxy } from "unpdf";
import { addressesInText, canonicalWebAddress } from "../../../shared/web-address.ts";
import { CONVERSION_LIMITS, ConversionRefused, createTextBuilder } from "./limits.ts";

type Line = { text: string; size: number; y: number };
type Page = { lines: Line[] };

export interface PdfReference {
  pages: number;
  markdown: string;
  addresses: string[];
}

const MAX_HEADING_CHARS = 120;
const HEADING_RATIOS = [1.6, 1.3, 1.12] as const;

async function readPage(
  page: Awaited<ReturnType<Awaited<ReturnType<typeof getDocumentProxy>>["getPage"]>>,
): Promise<Page> {
  const { items } = await page.getTextContent();
  const lines: Line[] = [];
  for (const item of items) {
    if (!("str" in item)) continue;
    const size = Math.abs(item.transform[3]) || item.height;
    const y = item.transform[5];
    const last = lines.at(-1);
    if (last && Math.abs(last.y - y) < size * 0.5) {
      last.text += item.str;
      last.size = Math.max(last.size, size);
    } else if (item.str.trim()) {
      lines.push({ text: item.str, size, y });
    }
  }
  return { lines: lines.filter((line) => line.text.trim()) };
}

function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_{}[\]<>#|~])/g, "\\$1").replace(/^([-+]|\d+[.)])(\s)/, "\\$1$2");
}

function bodySize(pages: readonly Page[]): number {
  const weight = new Map<number, number>();
  for (const { lines } of pages)
    for (const line of lines) {
      const size = Math.round(line.size * 2) / 2;
      weight.set(size, (weight.get(size) ?? 0) + line.text.length);
    }
  return [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

function pageToMarkdown(page: Page, body: number): string[] {
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let previous: Line | undefined;
  const flush = () => {
    if (paragraph.length > 0) blocks.push(escapeMarkdown(paragraph.join(" ")));
    paragraph = [];
  };
  for (const line of page.lines) {
    const text = line.text.replace(/\s+/g, " ").trim();
    const level = HEADING_RATIOS.findIndex((ratio) => line.size >= body * ratio);
    if (level >= 0 && text.length <= MAX_HEADING_CHARS) {
      flush();
      blocks.push(`${"#".repeat(level + 1)} ${escapeMarkdown(text)}`);
    } else {
      if (previous && Math.abs(previous.y - line.y) > line.size * 1.8) flush();
      paragraph.push(
        paragraph.length > 0 && paragraph[paragraph.length - 1].endsWith("-")
          ? `${paragraph.pop()?.slice(0, -1)}${text}`
          : text,
      );
    }
    previous = line;
  }
  flush();
  return blocks;
}

type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;

async function openPdf(bytes: Uint8Array): Promise<PdfDocument> {
  try {
    // Pass pdf.js a copy of the buffer; it takes ownership
    return await getDocumentProxy(new Uint8Array(bytes));
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    throw new ConversionRefused(
      "unreadable",
      name === "PasswordException" ? "The PDF is password protected." : "The PDF can't be read.",
    );
  }
}

export async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  const pdf = await openPdf(bytes);
  try {
    return pdf.numPages;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

async function readPdf(bytes: Uint8Array, includeAddresses: boolean): Promise<PdfReference> {
  const pdf = await openPdf(bytes);
  try {
    if (pdf.numPages > CONVERSION_LIMITS.pdf.pages)
      throw new ConversionRefused("too_large", "The PDF has too many pages.");
    const pages: Page[] = [];
    const addresses = new Set<string>();
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const text = await readPage(page);
      pages.push(text);
      if (includeAddresses) {
        for (const line of text.lines)
          for (const address of addressesInText(line.text)) addresses.add(address);
        for (const link of await page.getAnnotations({ intent: "display" })) {
          if (link.subtype !== "Link" || typeof link.url !== "string") continue;
          const address = canonicalWebAddress(link.url);
          if (address) addresses.add(address);
        }
      }
    }
    const body = bodySize(pages);
    const converted = pages.map((page) => pageToMarkdown(page, body));
    const headings = converted.some((blocks) => blocks.some((block) => block.startsWith("#")));
    const out = createTextBuilder();
    for (const [index, blocks] of converted.entries()) {
      if (blocks.length === 0) continue;
      const withPage =
        headings || pages.length === 1 ? blocks : [`## Page ${index + 1}`, ...blocks];
      if (!out.add(withPage.join("\n\n"))) break;
    }
    return { pages: pdf.numPages, markdown: out.text(), addresses: [...addresses] };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

export async function pdfToMarkdown(bytes: Uint8Array): Promise<string> {
  const { markdown } = await readPdf(bytes, false);
  if (!markdown) throw new ConversionRefused("no_text", "The PDF has no text to extract.");
  return markdown;
}

export function pdfReference(bytes: Uint8Array): Promise<PdfReference> {
  return readPdf(bytes, true);
}
