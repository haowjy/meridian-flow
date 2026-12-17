import { MAX_IMPORT_UPLOAD_BYTES } from "@meridian/contracts/agents";
import { assertBodySize, createError, getRequestHeader, type H3Event, readBody } from "nitro/h3";
import type { PackageUpload } from "../domains/packages/index.js";

const MAX_METADATA_BYTES = 2 * 1024 * 1024;

export async function readAgentImportRequest<T extends object>(
  event: H3Event,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
): Promise<{ request: T; upload?: PackageUpload }> {
  const contentType = getRequestHeader(event, "content-type");
  const multipart = contentType?.startsWith("multipart/form-data") ? contentType : undefined;
  await assertBodySize(event, MAX_METADATA_BYTES + (multipart ? MAX_IMPORT_UPLOAD_BYTES : 0));
  // H3's body-size wrapper retains the limited stream, but its formData reader
  // loses the multipart boundary header.
  const form = multipart
    ? await new Response(event.req.body, { headers: { "Content-Type": multipart } })
        .formData()
        .catch((cause: unknown) => {
          if (!(cause instanceof TypeError)) throw cause;
          throw createError({ statusCode: 400, message: "Invalid multipart upload" });
        })
    : undefined;
  const metadata = form?.get("request");
  let input: unknown;
  if (form) {
    try {
      if (typeof metadata !== "string") throw new Error();
      input = JSON.parse(metadata);
    } catch {
      throw createError({ statusCode: 400, message: "Invalid import metadata" });
    }
  } else {
    input = await readBody(event);
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid import request" });
  const request = parsed.data;
  const name = "upload" in request ? request.upload : undefined;
  if (!form && name === undefined) return { request };
  const file = form?.get("archive");
  if (typeof name !== "string" || !file || typeof file === "string")
    throw createError({ statusCode: 400, message: "Expected ZIP upload" });
  if (file.size > MAX_IMPORT_UPLOAD_BYTES)
    throw createError({ statusCode: 413, message: "ZIP upload is too large" });
  return { request, upload: { name, bytes: Buffer.from(await file.arrayBuffer()) } };
}
