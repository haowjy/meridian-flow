import { t } from "@lingui/core/macro";

import { diagramProviderForLanguage, EDITOR_DIAGRAM_PROVIDERS } from "../diagrams";

export const PLAIN_LANGUAGE = "plain";

const CODE_LANGUAGE_NAMES: Record<string, string> = {
  bash: "Bash",
  css: "CSS",
  diff: "Diff",
  json: "JSON",
  markdown: "Markdown",
  python: "Python",
  sql: "SQL",
  typescript: "TypeScript",
  yaml: "YAML",
};

export const FENCE_LANGUAGE_IDS: readonly string[] = [
  PLAIN_LANGUAGE,
  ...EDITOR_DIAGRAM_PROVIDERS.map((provider) => provider.language),
  ...Object.keys(CODE_LANGUAGE_NAMES),
];

export function fenceLanguageLabel(language: unknown): string {
  const id = typeof language === "string" && language ? language : PLAIN_LANGUAGE;
  if (id === PLAIN_LANGUAGE) return t`Plain text`;
  return diagramProviderForLanguage(id)?.name ?? CODE_LANGUAGE_NAMES[id] ?? id;
}
