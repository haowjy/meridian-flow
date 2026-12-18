import { promisify } from "node:util";
import { gzip } from "node:zlib";

const gzipAsync = promisify(gzip);
const encoder = new TextEncoder();

const BLOCK_SIZE = 512;
const MAX_USTAR_NAME = 100;
const MAX_OCTAL_SIZE = 0o77777777777;

export interface TarEntry {
  path: string;
  bytes: Uint8Array;
}

function writeAscii(target: Uint8Array, offset: number, maxLen: number, value: string): void {
  const limit = Math.min(maxLen, value.length);
  for (let i = 0; i < limit; i += 1) {
    target[offset + i] = value.charCodeAt(i) & 0x7f;
  }
}

function writeOctal(target: Uint8Array, offset: number, width: number, value: number): void {
  const str = value.toString(8).padStart(width - 1, "0");
  writeAscii(target, offset, width - 1, str.slice(-(width - 1)));
  target[offset + width - 1] = 0;
}

function makeHeader(name: string, size: number, typeflag: string, mtimeSec: number): Uint8Array {
  const header = new Uint8Array(BLOCK_SIZE);
  writeAscii(header, 0, MAX_USTAR_NAME, name);
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size <= MAX_OCTAL_SIZE ? size : 0);
  writeOctal(header, 136, 12, mtimeSec);
  // Checksum field is filled with spaces while computing the unsigned byte sum.
  header.fill(0x20, 148, 156);
  header[156] = typeflag.charCodeAt(0);
  writeAscii(header, 257, 6, "ustar");
  header[262] = 0;
  writeAscii(header, 263, 2, "00");

  let checksum = 0;
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    checksum += header[i] ?? 0;
  }
  const chksumStr = checksum.toString(8).padStart(6, "0");
  writeAscii(header, 148, 6, chksumStr);
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function formatPaxRecord(key: string, value: string): Uint8Array {
  const body = encoder.encode(` ${key}=${value}\n`);
  let total = body.byteLength + 1;
  while (String(total).length + body.byteLength !== total) {
    total = String(total).length + body.byteLength;
  }
  return encoder.encode(`${total} ${key}=${value}\n`);
}

function isPureAscii(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const b = bytes[i] ?? 0;
    if (b === 0 || b >= 0x80) return false;
  }
  return true;
}

function asciiFallbackName(path: string, prefix = ""): string {
  const safe = path.replace(/[^\x20-\x7e]/g, "_");
  const full = prefix ? `${prefix}${safe}` : safe;
  return full.slice(0, MAX_USTAR_NAME);
}

function paddedBlockSize(byteLength: number): number {
  return Math.ceil(byteLength / BLOCK_SIZE) * BLOCK_SIZE;
}

export function packTar(entries: readonly TarEntry[]): Uint8Array {
  const mtimeSec = Math.floor(Date.now() / 1000);
  const chunks: Uint8Array[] = [];
  let totalBytes = BLOCK_SIZE * 2; // two zero-filled EOF blocks

  for (const entry of entries) {
    const cleanPath = entry.path.replace(/^\/+/, "");
    const nameBytes = encoder.encode(cleanPath);
    const needsPaxPath = nameBytes.byteLength > MAX_USTAR_NAME || !isPureAscii(nameBytes);
    const needsPaxSize = entry.bytes.byteLength > MAX_OCTAL_SIZE;

    if (needsPaxPath || needsPaxSize) {
      const paxParts: Uint8Array[] = [];
      if (needsPaxPath) paxParts.push(formatPaxRecord("path", cleanPath));
      if (needsPaxSize) paxParts.push(formatPaxRecord("size", String(entry.bytes.byteLength)));
      const paxLen = paxParts.reduce((sum, part) => sum + part.byteLength, 0);
      const paxData = new Uint8Array(paxLen);
      let off = 0;
      for (const part of paxParts) {
        paxData.set(part, off);
        off += part.byteLength;
      }
      chunks.push(makeHeader(asciiFallbackName(cleanPath, "PaxHeaders/"), paxLen, "x", mtimeSec));
      chunks.push(paxData);
      totalBytes += BLOCK_SIZE + paddedBlockSize(paxLen);
    }

    const headerName = needsPaxPath ? asciiFallbackName(cleanPath) : cleanPath;
    chunks.push(makeHeader(headerName, entry.bytes.byteLength, "0", mtimeSec));
    chunks.push(entry.bytes);
    totalBytes += BLOCK_SIZE + paddedBlockSize(entry.bytes.byteLength);
  }

  const tar = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < chunks.length; i += 2) {
    const header = chunks[i];
    const data = chunks[i + 1];
    if (!header || !data) continue;
    tar.set(header, offset);
    offset += BLOCK_SIZE;
    if (data.byteLength > 0) {
      tar.set(data, offset);
      offset += paddedBlockSize(data.byteLength);
    }
  }

  return tar;
}

export async function packTarGz(entries: readonly TarEntry[]): Promise<Uint8Array> {
  return new Uint8Array(await gzipAsync(packTar(entries)));
}
