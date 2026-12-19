import { t } from "@lingui/core/macro";
import { shownTitle } from "@meridian/contracts/protocol";

export function commentFileLabel(documentName: string | null | undefined): string {
  const slug = shownTitle(documentName ?? "", true)
    .replace(/-/g, " ")
    .trim();
  return slug ? t`Comment (${slug})` : t`Comment`;
}
