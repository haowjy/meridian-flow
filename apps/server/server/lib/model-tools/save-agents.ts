import {
  type AgentsLevel,
  agentsLocationOf,
  type SaveOutcome,
  shownFindings,
} from "@meridian/contracts/agents";
import { meridianErrorFromTool } from "@meridian/contracts/errors";
import type { ThreadId } from "@meridian/contracts/runtime";
import { z } from "zod";
import { parseUnifiedContextUriResult } from "../../domains/context/index.js";
import type { BoundAgentCatalog } from "../../domains/packages/index.js";
import {
  modelToolSchema,
  renderAsText,
  type ToolHandlerContext,
  type ToolRegistration,
} from "../../domains/runtime/index.js";
import type { ToolWiringDeps } from "./tool-context.js";

const SaveAgentsInputSchema = z
  .object({
    packages: z
      .array(z.string().min(1))
      .min(1)
      .describe(
        "The packages to save: `.agents` for the project's own Agent files, `~/.agents` for yours, `.agents/packages/<name>` or `~/.agents/packages/<name>` for an import. A file's path names its package.",
      ),
  })
  .strict();

const LEVEL_NAME: Record<AgentsLevel, string> = { project: ".agents", user: "~/.agents" };

function packageOf(path: string): { level: AgentsLevel; folder: string } | null {
  const parsed = parseUnifiedContextUriResult(path);
  const at = parsed.ok ? agentsLocationOf(parsed.value.scheme, parsed.value.path) : null;
  if (!at) return null;
  const [dir, name] = at.path.split("/");
  return { level: at.level, folder: dir === "packages" && name ? `packages/${name}/` : "" };
}

const where = (item: Pick<SaveOutcome, "level" | "folder">) =>
  `${LEVEL_NAME[item.level]}${item.folder ? `/${item.folder.replace(/\/$/, "")}` : ""}`;

const line = (finding: SaveOutcome["findings"][number]) => {
  const key = finding.path.length ? ` ${finding.path.join(".")}` : "";
  return `  [${finding.code}]${key}: ${finding.message}`;
};

function byFile(
  findings: SaveOutcome["findings"],
  packagePath: string,
  verdict: (file: string, own: SaveOutcome["findings"]) => string,
): string[] {
  return [...new Set(findings.map((finding) => finding.file))].flatMap((file) => {
    const own = findings.filter((finding) => finding.file === file);
    return [`${packagePath}/${file} ${verdict(file, own)}:`, ...own.map(line)];
  });
}

export function renderSaveOutcomes(outcomes: SaveOutcome[]): string {
  if (outcomes.length === 0)
    return "Nothing to save: those packages have no files and no saved version.";
  return outcomes
    .map((item) => {
      const findings = shownFindings(item.findings);
      const errors = findings.filter((finding) => finding.severity === "error");
      const warnings = findings.filter((finding) => finding.severity === "warning");
      const packagePath = where(item);
      const saved = item.changes
        .map(({ path, change }) => `${packagePath}/${path.slice(item.folder.length)} (${change})`)
        .join(", ");
      return [
        `${packagePath}:`,
        item.outcome === "saved"
          ? `Saved: ${saved}. New chats use the new save; this chat keeps its version.`
          : errors.length
            ? "Nothing saved."
            : "No changes to save.",
        ...byFile(errors, packagePath, (file, own) => {
          const status = own.some((finding) => finding.code === "flow.manifest-missing")
            ? "is missing"
            : "was not saved";
          return item.kept.includes(file) ? `${status}; its previous version stays in use` : status;
        }),
        ...(warnings.length
          ? ["Warnings (they don't stop a Save):", ...byFile(warnings, packagePath, () => "has")]
          : []),
        ...(item.renamed.length ? [`Renamed: ${item.renamed.join("; ")}`] : []),
      ].join("\n");
    })
    .join("\n\n");
}

export function createSaveAgentsRegistration(
  deps: Pick<ToolWiringDeps, "threads"> & {
    agentCatalog: Pick<BoundAgentCatalog, "savePackages">;
  },
): ToolRegistration {
  return {
    source: "core",
    definition: {
      type: "function",
      name: "save_agents",
      description:
        "Save Agent packages so new chats use them. Edits to Agent files are not used until saved. A file with an error is not saved. The other files save, the rejected file's previous version stays in use if there is one, and the result tells you what to fix before saving again. Warnings do not stop a Save. Chats already running keep the version they started with. Only an Agent whose frontmatter says `mode: primary` can start a chat; leave `mode` out, or write `mode: subagent`, for one other Agents call.",
      inputSchema: modelToolSchema(SaveAgentsInputSchema),
    },
    input: SaveAgentsInputSchema,
    sequential: true,
    timeoutMs: 30_000,
    execution: {
      type: "server",
      handler: async (input: unknown, ctx: ToolHandlerContext) => {
        const { packages } = input as z.output<typeof SaveAgentsInputSchema>;
        const thread = await deps.threads.findById(ctx.threadId as ThreadId);
        if (!thread) {
          return {
            isError: true,
            output: meridianErrorFromTool("This conversation was not found."),
          };
        }
        const targets = packages.map((path) => ({ path, target: packageOf(path) }));
        const unknown = targets.filter((item) => !item.target).map((item) => item.path);
        if (unknown.length) {
          return {
            isError: true,
            output: meridianErrorFromTool(
              `Not an Agent package: ${unknown.join(", ")}. Name .agents, ~/.agents, or an import under packages/.`,
            ),
          };
        }
        const outcomes = await deps.agentCatalog.savePackages(thread.userId, {
          by: "ai",
          projectId: thread.projectId,
          packages: targets.flatMap((item) => item.target ?? []),
        });
        return { output: { outcomes }, metadata: { agentsSaved: outcomes } };
      },
    },
    renderResult: renderAsText((result: unknown) =>
      renderSaveOutcomes((result as { outcomes: SaveOutcome[] }).outcomes),
    ),
  };
}
