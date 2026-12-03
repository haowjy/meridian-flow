import { Err, type Result } from "../../shared/result.js";
import {
  derivedObjectKeys,
  type ObjectStorePort,
  objectStoreKeyFromStorageUrl,
  previewObjectKey,
} from "../storage/index.js";
import type { BinaryFileRef, ContextError } from "./ports/context-port.js";

export interface PreparedBinaryCopy {
  storageUrl: string;
  key: string;
  mimeType: string;
  sizeBytes: number;
  hasPreview: boolean;
}

export async function prepareBinaryCopy(input: {
  objectStore: ObjectStorePort;
  source: Pick<BinaryFileRef, "uri" | "hasPreview"> & {
    storageUrl: string | null;
    mimeType: string | null;
  };
}): Promise<Result<PreparedBinaryCopy, ContextError>> {
  if (!input.source.storageUrl || !input.source.mimeType) {
    return ioError(input.source.uri, "The source file has no stored object or MIME type.");
  }
  const sourceKey = objectStoreKeyFromStorageUrl(input.source.storageUrl);
  if (!sourceKey) return ioError(input.source.uri, "The source file has no stored object.");
  const key = `copies/${crypto.randomUUID()}`;
  const copy = await input.objectStore.copy(sourceKey, key);
  if (!copy.ok) return ioError(input.source.uri, copy.error.message);
  const sources = derivedObjectKeys(sourceKey);
  const copied = await Promise.all(
    derivedObjectKeys(key).map((to, index) => input.objectStore.copy(sources[index], to)),
  );
  const hasPreview =
    input.source.hasPreview === true && copied[sources.indexOf(previewObjectKey(sourceKey))].ok;
  return {
    ok: true,
    value: {
      storageUrl: copy.value.storageUrl,
      key,
      mimeType: input.source.mimeType,
      sizeBytes: copy.value.sizeBytes,
      hasPreview,
    },
  };
}

function ioError(uri: string, message: string): Result<never, ContextError> {
  return Err({ code: "io_error", uri, message });
}
