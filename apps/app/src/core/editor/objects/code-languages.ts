import { t } from "@lingui/core/macro";

import { diagramProviderForLanguage, EDITOR_DIAGRAM_PROVIDERS } from "../diagrams";

export const PLAIN_LANGUAGE = "plain";

const CODE_LANGUAGE_NAMES: Record<string, string> = {
  bash: "Bash",
  css: "CSS",
  diff: "Diff",
  javascript: "JavaScript",
  json: "JSON",
  markdown: "Markdown",
  python: "Python",
  sql: "SQL",
  typescript: "TypeScript",
  yaml: "YAML",
};

const CODE_LANGUAGE_ALIASES: Record<string, string> = {
  cjs: "javascript",
  js: "javascript",
  jsx: "javascript",
  md: "markdown",
  mjs: "javascript",
  py: "python",
  sh: "bash",
  shell: "bash",
  ts: "typescript",
  tsx: "typescript",
  yml: "yaml",
  zsh: "bash",
};

export const FENCE_LANGUAGE_IDS: readonly string[] = [
  PLAIN_LANGUAGE,
  ...EDITOR_DIAGRAM_PROVIDERS.map((provider) => provider.language),
  ...Object.keys(CODE_LANGUAGE_NAMES),
];

export function canonicalFenceLanguage(language: unknown): string {
  const raw = typeof language === "string" ? language.trim().toLowerCase() : "";
  if (!raw || raw === PLAIN_LANGUAGE || raw === "text" || raw === "plaintext" || raw === "txt") {
    return PLAIN_LANGUAGE;
  }
  return CODE_LANGUAGE_ALIASES[raw] ?? raw;
}

export function fenceLanguageLabel(language: unknown): string {
  const id = canonicalFenceLanguage(language);
  if (id === PLAIN_LANGUAGE) return t`Plain text`;
  return diagramProviderForLanguage(id)?.name ?? CODE_LANGUAGE_NAMES[id] ?? id;
}
