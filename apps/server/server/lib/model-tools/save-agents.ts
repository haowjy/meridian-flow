import { randomUUID } from "node:crypto";
import type { CommandId } from "@meridian/contracts";
import { formatAddress, parseToolAddress } from "@meridian/contracts/address";
import {
  type AgentsLevel,
  agentPackageOf,
  agentsLocationOf,
  type SaveOutcome,
  shownFindings,
} from "@meridian/contracts/agents";
import { meridianErrorFromTool } from "@meridian/contracts/errors";
import type { ThreadId } from "@meridian/contracts/runtime";
import { z } from "zod";
import {
  modelToolSchema,
  renderAsText,
  type ToolHandlerContext,
  type ToolRegistration,
} from "../../domains/runtime/index.js";
import { uuidV5 } from "../../shared/model-edit-ids.js";
import { flowAddress } from "./mini-bash-fs.js";
import type { ToolWiringDeps } from "./tool-context.js";

const SaveAgentsInputSchema = z.strictObject({
  paths: z
    .array(z.string().min(1))
    .min(1)
    .describe(
      "Pass the exact paths of the Agent or skill files you edited, as returned by read or edit. Pass a package root only when asked to save the whole package: .mars, ~/.mars, or either root followed by /packages/<name>.",
    ),
});

function saveTarget(input: string): { level: AgentsLevel; folder: string; path?: string } | null {
  const parsed = parseToolAddress(flowAddress(input.trim()) ?? input);
  const at = parsed ? agentsLocationOf(parsed) : null;
  if (!at) return null;
  if (at.path === "packages") return null;
  const folder = agentPackageOf(at.path)?.folder ?? "";
  const whole = at.path === "" || at.path === folder.slice(0, -1);
  return { level: at.level, folder, path: whole ? undefined : at.path };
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
  if (outcomes.length === 0) return "Nothing to save at the requested paths.";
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
          ? `Saved: ${saved}. New chats use the new save. This chat keeps its Agent and the skills that Agent names; it can invoke other saved skills by name now.`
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
  deps: Pick<ToolWiringDeps, "threads" | "packageWorkspace" | "agentCommands">,
): ToolRegistration {
  return {
    source: "core",
    advertise: false,
    definition: {
      type: "function",
      name: "save_agents",
      description: [
        "Publish only the Agent or skill files you changed so new chats use them. Use the exact file paths from your edit in `paths`, not the package folder. Only name a package root when asked to publish the entire package, including other unsaved edits.",
        "A file with an error keeps its last save, if any; other selected files still save. Warnings do not block a Save. Running chats keep their Agent and the skills it names; other skills are read when invoked.",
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
        const { paths } = input as z.output<typeof SaveAgentsInputSchema>;
        const thread = await deps.threads.findById(ctx.threadId as ThreadId);
        if (!thread) {
          return {
            isError: true,
            output: meridianErrorFromTool("This conversation was not found."),
          };
        }
        const targets = new Map<string, { level: AgentsLevel; folder: string; paths?: string[] }>();
        for (const path of paths) {
          const target = saveTarget(path);
          if (!target)
            return {
              isError: true,
              output: meridianErrorFromTool(
                `Not an Agent file or package: ${path}. Use a file or package path in .mars or ~/.mars.`,
              ),
            };
          const key = JSON.stringify([target.level, target.folder]);
          const prior = targets.get(key);
          if (!prior || target.path === undefined) {
            targets.set(key, {
              level: target.level,
              folder: target.folder,
              paths: target.path === undefined ? undefined : [target.path],
            });
          } else {
            prior.paths?.push(target.path);
          }
        }
        const outcomes: SaveOutcome[] = [];
        const projectId = thread.projectId;
        const callId = ctx.toolCallId ?? randomUUID();
        for (const { paths, ...ref } of targets.values()) {
          const scope = { ...ref, projectId };
          const body = {
            ...scope,
            paths: paths && [...new Set(paths)].sort(),
            by: "ai" as const,
          };
          const commandId = uuidV5(
            SAVE_NAMESPACE,
            JSON.stringify([ctx.threadId, ctx.turnId, callId, ref.level, ref.folder]),
          ) as CommandId;
          const action = await deps.agentCommands<
            Awaited<ReturnType<typeof deps.packageWorkspace.savePackage>>
          >({ accountId: thread.userId, commandId, scope, kind: "agent_save", body }, (write) =>
            write(() => deps.packageWorkspace.savePackage(thread.userId, body)),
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
