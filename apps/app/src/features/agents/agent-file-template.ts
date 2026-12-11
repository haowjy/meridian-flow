import { agentsFileOf } from "@meridian/contracts/agents";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { DocumentSessionRegistryPort } from "@/core/editor/document-session-registry";
import { loadMars } from "@/lib/mars-schema";

export async function agentFrontmatterTemplate(
  kind: "agent" | "skill",
  slug: string,
): Promise<string> {
  const { rewriteBlock } = await loadMars();
  const describe =
    kind === "agent" ? `What ${slug} does, and when to pick it.` : `When to use ${slug}.`;
  return `---\n${rewriteBlock([
    ["name", slug],
    ["description", describe],
    ...(kind === "agent"
      ? ([
          ["models", ["sonnet"]],
          ["skills", { load: [], available: [] }],
        ] satisfies Parameters<typeof rewriteBlock>[0])
      : []),
  ])}---\n\n`;
}

export async function agentFileTemplate(levelPath: string): Promise<string | null> {
  const file = agentsFileOf(levelPath);
  if (!file) return null;
  const frontmatter = await agentFrontmatterTemplate(file.kind, file.slug);
  return file.kind === "agent"
    ? frontmatter
    : `${frontmatter}Write the steps of ${file.slug} here.\n`;
}

export async function writeFirstText(
  registry: Pick<DocumentSessionRegistryPort, "admit" | "get" | "retain" | "release"> & {
    ensureReady?: DocumentSessionRegistryPort["ensureReady"];
  },
  projectId: string,
  documentId: string,
  text: string,
): Promise<void> {
  await registry.ensureReady?.();
  const [{ readCodeBlock }, { roomSchema }] = await Promise.all([
    import("@meridian/loro-prosemirror"),
    import("@/core/editor/room-content"),
  ]);
  const lease = registry.admit(projectId as ProjectId, documentId as DocumentId);
  const owner = `first-text:${documentId}`;
  registry.retain(owner, [lease]);
  try {
    const session = registry.get(lease);
    await session.whenLocalPersistenceSynced();
    if (readCodeBlock(session.docs, roomSchema())?.textContent) return;
    session.writeCodeText(text, "source");
  } finally {
    registry.release(owner);
  }
}

export async function writeFirstAgentText(
  registry: Parameters<typeof writeFirstText>[0],
  projectId: string,
  documentId: string,
  levelPath: string,
): Promise<void> {
  const template = await agentFileTemplate(levelPath);
  if (template) await writeFirstText(registry, projectId, documentId, template);
}
