import { t } from "@lingui/core/macro";
import { MAX_UPLOAD_BYTES } from "@meridian/contracts/protocol";

import { formatBytes } from "./format-size";

export function fileTooLargeMessage(): string {
  const limit = formatBytes(MAX_UPLOAD_BYTES);
  return t`File too large (limit: ${limit})`;
}
