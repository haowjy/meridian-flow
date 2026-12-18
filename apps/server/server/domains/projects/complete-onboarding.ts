import { randomUUID } from "node:crypto";
import type { Project, ProjectTemplate } from "@meridian/contracts/projects";
import {
  childAtSegment,
  documentFilenameAt,
  type OnboardingAnswers,
  renderFilename,
  sourceAddress,
} from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { childrenOf, LIVE, ROOT, SYSTEM_ACTOR } from "@meridian/project-tree";
import { runInDrizzleTransaction } from "../../shared/drizzle-transaction.js";
import type { DocumentCreationAggregate, MarkdownDocumentStore } from "../collab/index.js";
import type { TreeListStore } from "../tree/index.js";
import type { CreateProjectWithTemplateInput } from "./create-project.js";
import type { UserRepository } from "./ports/user-repository.js";

const AGENTS_MD_PATH = "AGENTS.md";
const MAX_TITLE_WORDS = 6;
const MAX_TITLE_LENGTH = 60;

export function onboardingTemplateFor(kindOfWork: string | null | undefined): ProjectTemplate {
  const normalized = kindOfWork?.trim().toLowerCase() ?? "";
  if (!normalized) return "book";
  if (normalized === "world" || normalized === "a world or setting") return "world";
  if (normalized === "script" || normalized === "a script") return "script";
  if (normalized === "article" || normalized === "non-fiction" || normalized === "nonfiction") {
    return "article";
  }
  return "book";
}

export function titleFromOnboardingIdea(idea: string | null | undefined): string {
  const normalized = idea?.replace(/\s+/g, " ").trim() ?? "";
  if (!normalized) return "Untitled";

  const words = normalized.split(" ");
  const chosen: string[] = [];
  let length = 0;
  for (const word of words) {
    if (chosen.length >= MAX_TITLE_WORDS) break;
    const nextLength = length === 0 ? word.length : length + 1 + word.length;
    if (chosen.length > 0 && nextLength > MAX_TITLE_LENGTH) break;
    chosen.push(word);
    length = nextLength;
  }

  let title = chosen.join(" ");
  if (title.length > MAX_TITLE_LENGTH) {
    title = title.slice(0, MAX_TITLE_LENGTH).trimEnd();
  }
  const truncated = chosen.length < words.length || title.length < normalized.length;
  if (truncated) {
    title = title.replace(/[,;:.!?\-–—]+$/u, "").trimEnd();
  }
  return title || "Untitled";
}

function cleanAnswer(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function cleanAnswerList(values: readonly string[] | null | undefined): string[] {
  if (!values) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    cleaned.push(trimmed);
  }
  return cleaned;
}

export function renderAboutMeSection(answers: OnboardingAnswers): string | null {
  const lines: string[] = [];
  const experience = cleanAnswer(answers.experience);
  const workingStyle = cleanAnswer(answers.workingStyle);
  const helpWanted = cleanAnswerList(answers.helpWanted);
  if (experience) lines.push(`- Writing experience: ${experience}`);
  if (workingStyle) lines.push(`- How I work: ${workingStyle}`);
  if (helpWanted.length > 0) lines.push(`- Where I want help: ${helpWanted.join(", ")}`);
  if (lines.length === 0) return null;
  return `## About me\n\n${lines.join("\n")}`;
}

export function upsertAboutMeSection(existingMarkdown: string, sectionMarkdown: string): string {
  const lines = existingMarkdown.split(/\r?\n/);
  let start = -1;
  let headingLevel = 2;

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i]?.match(/^(#{1,6})\s+about\s+me\s*$/i);
    if (match) {
      start = i;
      headingLevel = match[1]?.length ?? 2;
      break;
    }
  }

  if (start === -1) {
    const trimmed = existingMarkdown.trimEnd();
    return trimmed ? `${trimmed}\n\n${sectionMarkdown}\n` : `${sectionMarkdown}\n`;
  }

  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const heading = lines[i]?.match(/^(#{1,6})\s+/);
    if (heading && (heading[1]?.length ?? 0) <= headingLevel) {
      end = i;
      break;
    }
  }

  const before = lines.slice(0, start).join("\n").trimEnd();
  const after = lines.slice(end).join("\n").trimStart();
  return `${[before, sectionMarkdown, after].filter(Boolean).join("\n\n")}\n`;
}

export function renderSpaceOnboardingSection(answers: OnboardingAnswers): string | null {
  const lines: string[] = [];
  const kindOfWork = cleanAnswer(answers.kindOfWork);
  const stage = cleanAnswer(answers.stage);
  if (kindOfWork) lines.push(`- Working on: ${kindOfWork}`);
  if (stage) lines.push(`- Stage: ${stage}`);
  if (lines.length === 0) return null;
  return `## About this Space\n\n${lines.join("\n")}`;
}

export function appendSpaceOnboardingSection(
  existingMarkdown: string,
  sectionMarkdown: string,
): string {
  const trimmed = existingMarkdown.trimEnd();
  return trimmed ? `${trimmed}\n\n${sectionMarkdown}\n` : `${sectionMarkdown}\n`;
}

export type CompleteOnboardingDeps = {
  db: Database;
  users: Pick<UserRepository, "markOnboarded">;
  documents: Pick<
    MarkdownDocumentStore,
    "readAsMarkdown" | "writeDocument" | "seedFromMarkdown" | "bindStatic"
  > &
    Pick<DocumentCreationAggregate, "createDocuments">;
  treeLists: Pick<TreeListStore, "read" | "submit">;
  createProject(input: CreateProjectWithTemplateInput): Promise<Project>;
};

export type CompleteOnboardingInput = {
  projectId: ProjectId;
  personalSpaceId: ProjectId;
  userId: UserId;
  answers?: OnboardingAnswers | null;
  idea?: string | null;
};

export type CompleteOnboardingResult = {
  project: Project;
  template: ProjectTemplate;
  onboardedAt: string;
};

async function upsertRootAgentsMd(
  deps: Pick<CompleteOnboardingDeps, "documents" | "treeLists">,
  projectId: ProjectId,
  transform: (existing: string | null) => string | null,
): Promise<void> {
  const existingId = await deps.treeLists.read({
    lists: [{ kind: "project", projectId }],
    view: ([{ writer }]) => {
      const match = childAtSegment(childrenOf(writer.view(LIVE), ROOT), AGENTS_MD_PATH);
      return match?.kind === "document" ? (match.id as DocumentId) : undefined;
    },
  });

  if (existingId) {
    const read = await deps.documents.readAsMarkdown(existingId);
    if (!read.ok) {
      throw new Error(`Failed to read ${AGENTS_MD_PATH} in Space ${projectId}: ${read.error.code}`);
    }
    const next = transform(read.value);
    if (next === null) return;
    await deps.documents.writeDocument({
      documentId: existingId,
      markdown: next,
      origin: { type: "system" },
    });
    return;
  }

  const next = transform(null);
  if (next === null) return;

  const parsed = documentFilenameAt(sourceAddress("space", AGENTS_MD_PATH));
  if (!parsed.ok) {
    throw new Error(`Invalid path ${AGENTS_MD_PATH}: ${parsed.error.message}`);
  }
  const documentId = randomUUID() as DocumentId;
  const name = renderFilename(parsed.value.name, parsed.value.extension);
  const filetype = parsed.value.filetype;

  const created = await deps.documents.createDocuments({
    persistIdentities: async () => {
      await deps.treeLists.submit({
        lists: [{ kind: "project", projectId }],
        make: ([{ writer }]) => {
          writer.create(LIVE, SYSTEM_ACTOR, {
            kind: "document",
            filetype,
            name,
            parent: ROOT,
            node: documentId,
          });
        },
      });
      return [documentId];
    },
    initializeContent: async () => {
      const seeded = await deps.documents.seedFromMarkdown(
        documentId,
        deps.documents.bindStatic(next, filetype),
        { type: "system" },
      );
      if (!seeded.ok) {
        throw new Error(
          `Failed to seed ${AGENTS_MD_PATH} in Space ${projectId}: ${seeded.error.code}`,
        );
      }
    },
  });
  if (!created.created) {
    throw new Error(`Failed to create ${AGENTS_MD_PATH} in Space ${projectId}`);
  }
}

export async function completeOnboarding(
  deps: CompleteOnboardingDeps,
  input: CompleteOnboardingInput,
): Promise<CompleteOnboardingResult> {
  const answers = input.answers ?? {};
  const template = onboardingTemplateFor(answers.kindOfWork);
  const title = titleFromOnboardingIdea(input.idea);
  const aboutMe = renderAboutMeSection(answers);
  const spaceSection = renderSpaceOnboardingSection(answers);

  return runInDrizzleTransaction(
    deps.db,
    {
      label: "onboarding.complete",
      writeKeys: {
        accounts: [input.userId],
        projects: [input.projectId, input.personalSpaceId],
      },
    },
    async () => {
      const project = await deps.createProject({
        id: input.projectId,
        userId: input.userId,
        title,
        description: null,
        template,
      });

      if (spaceSection) {
        await upsertRootAgentsMd(deps, project.id, (existing) =>
          appendSpaceOnboardingSection(existing ?? "", spaceSection),
        );
      }

      if (aboutMe) {
        await upsertRootAgentsMd(deps, input.personalSpaceId, (existing) =>
          upsertAboutMeSection(existing ?? "", aboutMe),
        );
      }

      const onboardedAt = await deps.users.markOnboarded(input.userId);
      return { project, template, onboardedAt };
    },
  );
}
