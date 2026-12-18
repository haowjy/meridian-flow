import {
  DOCUMENT_NOT_FOUND_MESSAGE,
  type DocumentToolCommand,
  markdownSections,
  modelResult,
  normalizeRequestedSlug,
  type ReadToolInput,
  sectionNotFoundMessage,
  splitDocumentFile,
  type WriteErrorStatus,
} from "@meridian/agent-edit/integration";
import { documentPathKey, splitDocumentHrefSuffix } from "@meridian/contracts";
import { meridianErrorFromTool } from "@meridian/contracts/errors";
import { z } from "zod";
import {
  isSkillsUri,
  listSkillDir,
  readSkillFile,
  readSkillMd,
  renderSkillFile,
  SKILLS_URI_ROOT,
  type SkillFilesDeps,
  type SkillListEntry,
  visibleSkillNames,
} from "../loop/prompt/skill-files.js";
import { type InvalidArgumentIssue, invalidArgumentsResult } from "./invalid-arguments.js";
import { modelToolSchema } from "./model-tool-schema.js";
import type { ToolHandlerContext, ToolRegistration } from "./types.js";

const SkillToolInputSchema = z
  .object({
    name: z.string().min(1).describe("The skill's name as listed, e.g. story-review."),
  })
  .strict();

type SkillToolInput = z.output<typeof SkillToolInputSchema>;

const SKILL_WRITE = "Files under skills:// can only be read.";
const SKILL_GREP = "grep doesn't cover skills://.";

function blockSelectorRefusal(field: "in" | "around"): string {
  return `skills:// files have no paragraph numbers, so ${field} doesn't work here.`;
}

const NOT_MARKDOWN = "only markdown files under skills:// have headings.";

export function createSkillToolRegistrations(deps: SkillFilesDeps): ToolRegistration[] {
  return [
    {
      source: "skill",
      definition: {
        type: "function",
        name: "skill",
        description: "Invoke a skill listed under Skills.",
        inputSchema: modelToolSchema(SkillToolInputSchema),
      },
      mcp: { offered: true, readOnly: true },
      input: SkillToolInputSchema,
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: ToolHandlerContext) =>
          invokeSkill(deps, ctx.threadId, (input as SkillToolInput).name),
      },
    },
  ];
}

async function invokeSkill(deps: SkillFilesDeps, threadId: string, name: string) {
  const file = await readSkillMd(deps, threadId, name);
  if (file.kind === "text") return renderSkillFile(file.skill, file.path, file.text);
  const visible = await visibleSkillNames(deps, threadId);
  const missing = `Skill ${JSON.stringify(name)} isn't available.`;
  const message = visible.length
    ? `${missing} Skills you can invoke: ${visible.join(", ")}.`
    : `${missing} This chat has no skills to invoke yet: a skill is a SKILL.md saved in the Space under .mars/skills/<name>/.`;
  return { isError: true as const, output: meridianErrorFromTool(message, undefined, "not_found") };
}

function readError(status: WriteErrorStatus, message: string, path: string) {
  const { path: filename, suffix } = splitDocumentHrefSuffix(path);
  return {
    isError: true as const,
    output: modelResult({
      command: "read",
      status,
      payload: { path: documentPathKey(filename) + suffix, message },
    }),
  };
}

function invalidArguments(issues: InvalidArgumentIssue[]) {
  return { isError: true as const, output: invalidArgumentsResult(issues) };
}

export async function readSkill(deps: SkillFilesDeps, threadId: string, input: ReadToolInput) {
  const { path, format } = input;
  const selector = input.in !== undefined ? "in" : input.around !== undefined ? "around" : null;
  if (selector)
    return invalidArguments([{ path: selector, message: blockSelectorRefusal(selector) }]);
  const { filePath, fragment } = splitDocumentFile(path);
  const file = await readSkillFile(deps, threadId, filePath);
  if (file.kind === "binary") {
    return readError("binary_file", "The file is binary, so it can't be read as text.", path);
  }
  if (file.kind === "not_found") {
    return readError("document_not_found", DOCUMENT_NOT_FOUND_MESSAGE, path);
  }
  const outline = format === "outline";
  if (fragment === undefined && !outline) return renderSkillFile(file.skill, file.path, file.text);
  if (file.filetype !== "markdown") {
    return invalidArguments([
      { path: fragment === undefined ? "format" : "path", message: NOT_MARKDOWN },
    ]);
  }
  const { lines, sections } = markdownSections(file.text);
  const wanted = fragment === undefined ? undefined : normalizeRequestedSlug(fragment);
  const section = wanted === undefined ? null : sections.find(({ slug }) => slug === wanted);
  if (section === undefined) {
    return readError("not_found", sectionNotFoundMessage(fragment ?? ""), path);
  }
  const span = section ?? { start: 0, end: lines.length };
  const address = section ? `${file.path}#${section.slug}` : file.path;
  const headings = sections.filter(({ start }) => start >= span.start && start < span.end);
  if (!outline || headings.length === 0) {
    return renderSkillFile(
      file.skill,
      address,
      lines.slice(span.start, span.end).join("\n").trimEnd(),
    );
  }
  return renderSkillFile(
    file.skill,
    address,
    ["format: outline", "", ...headings.map(({ heading, slug }) => `${heading}  #${slug}`)].join(
      "\n",
    ),
  );
}

export async function skillsRootEntries(
  deps: SkillFilesDeps,
  threadId: string,
): Promise<SkillListEntry[]> {
  const skills = await listSkillDir(deps, threadId, SKILLS_URI_ROOT);
  return skills.entries.length > 0
    ? [{ kind: "directory", uri: SKILLS_URI_ROOT, readonly: true }]
    : [];
}

export function refuseSkillWrite(parsed: DocumentToolCommand) {
  const from = "from" in parsed ? parsed.from : undefined;
  const fromPaths =
    parsed.command === "edit"
      ? parsed.edits.map((item) => item.from?.path)
      : (from?.paths ?? [from?.path]);
  if (
    !isSkillsUri(parsed.path) &&
    !fromPaths.some((path) => path !== undefined && isSkillsUri(path))
  )
    return null;
  return {
    isError: true as const,
    output: modelResult({
      command: parsed.command,
      status: "invalid_write",
      payload: { message: SKILL_WRITE },
    }),
  };
}

export function refuseSkillGrep(path: string | undefined) {
  if (!path || !isSkillsUri(path)) return null;
  return { isError: true as const, output: meridianErrorFromTool(SKILL_GREP) };
}
