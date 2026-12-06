// tools/dev has no Vite dependency to provide vite/client; Vitest's transform supplies import.meta.glob.
interface ImportMeta {
  glob<T>(
    patterns: string | string[],
    options: { query: "?raw"; import: "default"; eager: true },
  ): Record<string, T>;
}
