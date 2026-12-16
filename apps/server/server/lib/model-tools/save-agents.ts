import { randomUUID } from "node:crypto";
import type { CommandId } from "@meridian/contracts";
import { formatAddress, parseToolAddress } from "@meridian/contracts/address";
import {
  type AgentsLevel,
  agentsLocationOf,
  type SaveOutcome,
  shownFindings,
} from "@meridian/contracts/agents";
import { meridianErrorFromTool } from "@meridian/contracts/errors";
import type { ThreadId } from "@meridian/contracts/runtime";
import { z } from "zod";
import type { StoredPackageAction } from "../../domains/packages/index.js";
import {
  modelToolSchema,
  renderAsText,
  type ToolHandlerContext,
  type ToolRegistration,
} from "../../domains/runtime/index.js";
import { uuidV5 } from "../../shared/model-edit-ids.js";
import type { ToolWiringDeps } from "./tool-context.js";

const SaveAgentsInputSchema = z
  .object({
    packages: z
      .array(z.string().min(1))
      .min(1)
      .describe(
        "The packages to save: `.mars` for the project's own Agent files, `~/.mars` for yours, `.mars/packages/<name>` or `~/.mars/packages/<name>` for an import. A file's path names its package.",
      ),
  })
  .strict();

function packageOf(path: string): { level: AgentsLevel; folder: string } | null {
  const parsed = parseToolAddress(path);
  const at = parsed ? agentsLocationOf(parsed) : null;
  if (!at) return null;
  const [dir, name] = at.path.split("/");
  return { level: at.level, folder: dir === "packages" && name ? `packages/${name}/` : "" };
}

const agentPath = (level: AgentsLevel, path: string) =>
  formatAddress({
    mount: { kind: level === "project" ? "space" : "home" },
    path: [".mars", path.replace(/\/$/, "")].filter(Boolean).join("/"),
  });

const line = (finding: SaveOutcome["findings"][number]) => {
  const key = finding.path.length ? ` ${finding.path.join(".")}` : "";
  return `  [${finding.code}]${key}: ${finding.message}`;
};

function byFile(
  findings: SaveOutcome["findings"],
  item: Pick<SaveOutcome, "level" | "folder">,
  verdict: (file: string, own: SaveOutcome["findings"]) => string,
): string[] {
  return [...new Set(findings.map((finding) => finding.file))].flatMap((file) => {
    const own = findings.filter((finding) => finding.file === file);
    return [
      `${agentPath(item.level, item.folder + file)} ${verdict(file, own)}:`,
      ...own.map(line),
    ];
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
      const saved = item.changes
        .map(({ path, change }) => `${agentPath(item.level, path)} (${change})`)
        .join(", ");
      return [
        `${agentPath(item.level, item.folder)}:`,
        item.outcome === "saved"
          ? `Saved: ${saved}. New chats use the new save; this chat keeps its version.`
          : errors.length
            ? "Nothing saved."
            : "No changes to save.",
        ...byFile(errors, item, (file, own) => {
          const status = own.some((finding) => finding.code === "flow.manifest-missing")
            ? "is missing"
            : "was not saved";
          return item.kept.includes(file) ? `${status}; its previous version stays in use` : status;
        }),
        ...(warnings.length
          ? ["Warnings (they don't stop a Save):", ...byFile(warnings, item, () => "has")]
          : []),
        ...(item.renamed.length ? [`Renamed: ${item.renamed.join("; ")}`] : []),
      ].join("\n");
    })
    .join("\n\n");
}

const SAVE_NAMESPACE = "807ac796-d144-4b27-b1f3-cdb8a9c05c25";

export function createSaveAgentsRegistration(
  deps: Pick<ToolWiringDeps, "threads" | "agentCatalog" | "agentCommands">,
): ToolRegistration {
  return {
    source: "core",
    advertise: false,
    definition: {
      type: "function",
      name: "save_agents",
      description: [
        "Save edited Agent packages (`.mars/`, `~/.mars/`) so new chats use them.",
        "Pass package paths in `packages`. Edits are not used until saved. A file with an error keeps its last save, if any; other files still save. Fix the reported error and save again. Warnings do not block a Save. Running chats keep their version.",
        "List an Agent in the chat picker with `mode: primary`, in the subagent roster with `mode: subagent`, or in both by leaving `mode` out.",
      ].join("\n"),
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
              `Not an Agent package: ${unknown.join(", ")}. Name .mars, ~/.mars, or an import under packages/.`,
            ),
          };
        }
        const outcomes: SaveOutcome[] = [];
        const projectId = thread.projectId;
        const callId = ctx.toolCallId ?? randomUUID();
        for (const ref of targets.flatMap(({ target }) => target ?? [])) {
          const scope = { level: ref.level, projectId };
          const body = { ...ref, projectId, by: "ai" as const };
          const commandId = uuidV5(
            SAVE_NAMESPACE,
            JSON.stringify([ctx.threadId, ctx.turnId, callId, ref.level, ref.folder]),
          ) as CommandId;
          const action = await deps.agentCommands<StoredPackageAction<{ outcomes: SaveOutcome[] }>>(
            { accountId: thread.userId, commandId, scope, kind: "agent_save", body },
            (write) =>
              write(async () => ({
                ...(await deps.agentCatalog.savePackage(thread.userId, body)),
                scope,
              })),
          );
          for (const outcome of action.response.outcomes)
            outcomes.push(
              action.inverse
                ? { ...outcome, undo: { commandId, actorId: thread.userId } }
                : outcome,
            );
        }
        return { output: { outcomes }, metadata: { agentsSaved: outcomes } };
      },
    },
    renderResult: renderAsText((result: unknown) =>
      renderSaveOutcomes((result as { outcomes: SaveOutcome[] }).outcomes),
    ),
  };
}
