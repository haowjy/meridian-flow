import { projectToolPolicy, type RetainedSkillReference } from "@meridian/contracts/agents";
import type { Thread } from "@meridian/contracts/threads";
import {
  type AgentRevisionStore,
  type BoundAgentCatalog,
  type SkillListing,
  skillDenied,
  skillListingFromMarkdown,
} from "../../../packages/index.js";
import { basename, dirname } from "../posix-path.js";

interface LoadedSkill extends SkillListing {
  readable: boolean;
}

export interface AvailableSkillListing {
  slug: string;
  name: string;
  description: string;
}

class SkillUnavailableError extends Error {
  readonly name = "SkillUnavailableError";

  constructor(slug: string) {
    super(`Skill "${slug}" is not available`);
  }
}

export async function resolveThreadUserInvocableSkills(input: {
  thread: Thread;
  agentCatalog: Pick<BoundAgentCatalog, "userSkills">;
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding" | "readSource">;
}): Promise<AvailableSkillListing[]> {
  if (input.thread.kind !== "primary") return [];
  const skills = await input.agentCatalog.userSkills(input.thread.userId, {
    projectId: input.thread.projectId,
  });
  const offered = new Map<string, AvailableSkillListing>(
    skills.map(({ slug, name, description }) => [slug, { slug, name, description }]),
  );
  const binding = await input.agentRevisions.readThreadBinding(input.thread.id);
  for (const reference of Object.values(binding?.invokedSkills ?? {})) {
    const { slug, name, description } = await listingFromBoundReference(
      input.agentRevisions,
      reference,
    );
    offered.set(slug, { slug, name, description });
  }
  return [...offered.values()];
}

export interface ChatSkillDeps {
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding" | "readSource">;
  agentCatalog: Pick<BoundAgentCatalog, "modelSkills">;
}

type ChatThread = Pick<Thread, "id" | "userId" | "projectId" | "kind">;

interface ChatSkills {
  /** What the system prompt lists under Skills. */
  listed: RetainedSkillReference[];
  /** Everything `skill` and `skills://` can invoke or read, by name. */
  usable: Map<string, RetainedSkillReference>;
}

type ChatBinding = NonNullable<Awaited<ReturnType<AgentRevisionStore["readThreadBinding"]>>>;

interface SkillSource {
  reference: RetainedSkillReference;
  /** Whether this source puts the skill in the prompt's Skills list. */
  listed: boolean;
}

/** The Agent's own choice, pinned at chat start. Ignores `model-invocable`. */
function agentSkills(binding: ChatBinding): SkillSource[] {
  const { load, available } = binding.configuration.skills;
  return [
    ...load.map((reference) => ({ reference, listed: false })),
    ...available.map((reference) => ({ reference, listed: true })),
  ];
}

/** Skills already used in this chat, such as one the writer ran from the slash menu. */
function chatSkills(binding: ChatBinding): SkillSource[] {
  return Object.values(binding.invokedSkills).map((reference) => ({ reference, listed: false }));
}

/** The Space's skills marked `model-invocable`, read live; the catalog owns that flag. */
async function spaceSkills(
  deps: ChatSkillDeps,
  thread: ChatThread,
  binding: ChatBinding,
): Promise<SkillSource[]> {
  const { configuration } = binding;
  if (configuration["skill-profile-only"]) return [];
  if (!projectToolPolicy(configuration, thread.kind).has("skill")) return [];
  const skills = await deps.agentCatalog.modelSkills(thread.userId, {
    projectId: thread.projectId,
  });
  return skills
    .filter(({ reference }) => !skillDenied(configuration, reference.name))
    .map(({ reference }) => ({ reference, listed: true }));
}

/**
 * The one answer to "which skills can this chat's model use", read by the prompt's Skills list,
 * the `skill` tool and `skills://` reads. The first source to name a skill supplies its copy, so the
 * Agent's pinned copy beats the Space's live one; `load` skills are already in the prompt in full,
 * so they are usable but never listed.
 */
export async function resolveChatSkills(
  deps: ChatSkillDeps,
  thread: ChatThread,
): Promise<ChatSkills> {
  const binding = await deps.agentRevisions.readThreadBinding(thread.id);
  if (!binding) return { listed: [], usable: new Map() };
  const preloaded = new Set(binding.configuration.skills.load.map((reference) => reference.name));
  const sources = [
    ...agentSkills(binding),
    ...chatSkills(binding),
    ...(await spaceSkills(deps, thread, binding)),
  ];
  const usable = new Map<string, RetainedSkillReference>();
  const listed = new Map<string, RetainedSkillReference>();
  for (const { reference, listed: list } of sources) {
    const kept = usable.get(reference.name) ?? reference;
    usable.set(reference.name, kept);
    if (list && !preloaded.has(reference.name)) listed.set(reference.name, kept);
  }
  return { listed: [...listed.values()], usable };
}

export async function resolveThreadModelAvailableSkills(
  deps: ChatSkillDeps,
  thread: ChatThread,
): Promise<AvailableSkillListing[]> {
  const { listed } = await resolveChatSkills(deps, thread);
  return Promise.all(
    listed.map(async (reference) => {
      const { slug, name, description } = await listingFromBoundReference(
        deps.agentRevisions,
        reference,
      );
      return { slug, name, description };
    }),
  );
}

export async function resolveThreadPreloadedSkills(input: {
  thread: Thread;
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding" | "readSource">;
}): Promise<LoadedSkill[]> {
  const binding = await input.agentRevisions.readThreadBinding(input.thread.id);
  if (!binding) return [];
  const loaded: LoadedSkill[] = [];
  for (const reference of binding.configuration.skills.load) {
    loaded.push({
      ...(await listingFromBoundReference(input.agentRevisions, reference)),
      readable: true,
    });
  }
  return loaded;
}

export async function loadUserSkillBody(input: {
  thread: Thread;
  slug: string;
  agentRevisions: Pick<
    AgentRevisionStore,
    "recordInvokedSkill" | "readThreadBinding" | "readSource"
  >;
  agentCatalog: Pick<BoundAgentCatalog, "resolveSkill">;
}): Promise<LoadedSkill> {
  if (input.thread.kind === "primary") {
    const pinned = (await input.agentRevisions.readThreadBinding(input.thread.id))?.invokedSkills[
      input.slug
    ];
    if (pinned) {
      return {
        ...(await listingFromBoundReference(input.agentRevisions, pinned)),
        readable: true,
      };
    }
    const found = await input.agentCatalog.resolveSkill(input.thread.userId, {
      projectId: input.thread.projectId,
      slug: input.slug,
    });
    if (found) {
      const readable = await input.agentRevisions.recordInvokedSkill(
        input.thread.id,
        found.reference,
      );
      return { ...found.skill, readable };
    }
  }
  throw new SkillUnavailableError(input.slug);
}

async function listingFromBoundReference(
  store: Pick<AgentRevisionStore, "readSource">,
  reference: RetainedSkillReference,
): Promise<SkillListing> {
  const source = await store.readSource(reference.packageRevisionId);
  const entry = source?.files[reference.path];
  if (!source || typeof entry !== "string") {
    throw new Error(`Retained skill "${reference.name}" is missing from package source`);
  }
  return skillListingFromMarkdown(entry, basename(dirname(reference.path)), reference.name);
}
