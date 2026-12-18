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
  /** Everything `skill` and `skills://` can load, by name. */
  usable: Map<string, RetainedSkillReference>;
}

export async function resolveChatSkills(
  deps: ChatSkillDeps,
  thread: ChatThread,
): Promise<ChatSkills> {
  const binding = await deps.agentRevisions.readThreadBinding(thread.id);
  if (!binding) return { listed: [], usable: new Map() };
  const { configuration, invokedSkills } = binding;
  const { load, available } = configuration.skills;
  const usable = new Map<string, RetainedSkillReference>();
  const listed = new Map<string, RetainedSkillReference>();
  const add = (reference: RetainedSkillReference, list: boolean) => {
    const kept = usable.get(reference.name) ?? reference;
    usable.set(reference.name, kept);
    if (list && !load.includes(kept)) listed.set(reference.name, kept);
  };
  for (const reference of load) add(reference, false);
  for (const reference of available) add(reference, true);
  for (const reference of Object.values(invokedSkills)) add(reference, false);
  const spaceSkills =
    !configuration["skill-profile-only"] &&
    projectToolPolicy(configuration, thread.kind).has("skill")
      ? await deps.agentCatalog.modelSkills(thread.userId, { projectId: thread.projectId })
      : [];
  for (const { reference } of spaceSkills) {
    if (!skillDenied(configuration, reference.name)) add(reference, true);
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
