import { Readable } from "node:stream";
import { Zip, ZipPassThrough } from "fflate";

const chunkBytes = 64 * 1024;
const zipLimitBytes = 4 * 1024 ** 3;
const zipHeadroomBytes = 64 * 1024 ** 2;
const maxEntries = 65535;
const fileAttrs = 0o100644 << 16;
const directoryAttrs = (0o40755 << 16) | 0x10;
const empty = new Uint8Array();

export type ZipEntry = {
  name: string;
  chunks?: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
};
export function zipTooLarge(bytes: number, entries: number) {
  return bytes >= zipLimitBytes - zipHeadroomBytes || entries >= maxEntries;
}

export function streamZipEntries(entries: Iterable<ZipEntry> | AsyncIterable<ZipEntry>): Readable {
  return Readable.from(
    (async function* () {
      let failure: Error | null = null;
      let written = 0;
      let count = 0;
      const queue: Uint8Array[] = [];
      const zip = new Zip((error, bytes) => {
        if (error) failure = error;
        else queue.push(bytes);
      });
      function* drain() {
        if (failure) throw failure;
        for (const bytes of queue.splice(0)) {
          written += bytes.byteLength;
          // fflate has no ZIP64, even if the caller's size estimates were within bounds.
          if (written >= zipLimitBytes) throw new Error("ZIP exceeds 4 GiB");
          yield bytes;
        }
      }
      try {
        for await (const { name, chunks } of entries) {
          if (++count >= maxEntries) throw new Error("ZIP has too many entries");
          const entry = new ZipPassThrough(name);
          // macOS unzip decodes MS-DOS names as CP437, even with the UTF-8 flag.
          entry.os = 3;
          entry.attrs = name.endsWith("/") ? directoryAttrs : fileAttrs;
          entry.mtime = new Date(1980, 0, 1);
          zip.add(entry);
          yield* drain();
          if (chunks) {
            for await (const chunk of chunks) {
              for (let offset = 0; offset < chunk.length; offset += chunkBytes) {
                entry.push(chunk.subarray(offset, offset + chunkBytes), false);
                yield* drain();
              }
            }
          }
          entry.push(empty, true);
          yield* drain();
        }
        zip.end();
        yield* drain();
      } finally {
        zip.terminate();
      }
    })(),
    { objectMode: false, highWaterMark: chunkBytes },
  );
}
