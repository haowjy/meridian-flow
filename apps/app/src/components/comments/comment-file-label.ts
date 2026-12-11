import { t } from "@lingui/core/macro";

export function commentFileLabel(documentName: string | null | undefined): string {
  const slug = (documentName ?? "").replace(/\.md$/i, "").replace(/-/g, " ").trim();
  return slug ? t`Comment (${slug})` : t`Comment`;
}
