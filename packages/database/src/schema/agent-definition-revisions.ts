import type {
  InvocationOverlay,
  ResolvedAgentConfiguration,
  RetainedSkillReference,
} from "@meridian/contracts/agents";
import { sql } from "drizzle-orm";
import { bigint, check, index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, idColumn } from "./_shared";
import { threads } from "./agent-threads";
import { commands } from "./collab";
import { projects } from "./content";
import { users } from "./users";

export const agentPackageRevisions = pgTable(
  "agent_package_revisions",
  {
    id: idColumn(),
    coordinate: text("coordinate").notNull(),
    contentDigest: text("content_digest").notNull(),
    source: jsonb("source").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("agent_package_revisions_coordinate_digest").on(
      table.coordinate,
      table.contentDigest,
    ),
  ],
);

export const agentDefinitionRevisions = pgTable(
  "agent_definition_revisions",
  {
    id: idColumn(),
    packageRevisionId: uuid("package_revision_id")
      .notNull()
      .references(() => agentPackageRevisions.id, { onDelete: "restrict" }),
    slug: text("slug").notNull(),
    grammarVersion: text("grammar_version").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    definition: jsonb("definition"),
    diagnostics: jsonb("diagnostics").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("agent_definition_revisions_package_slug_grammar").on(
      table.packageRevisionId,
      table.slug,
      table.grammarVersion,
    ),
    check(
      "agent_definition_revisions_unavailable_says_why",
      sql`${table.definition} IS NOT NULL OR jsonb_array_length(${table.diagnostics}) > 0`,
    ),
  ],
);

export const agentPackageSaves = pgTable(
  "agent_package_saves",
  {
    id: idColumn(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    folder: text("folder").notNull(),
    packageRevisionId: uuid("package_revision_id").references(() => agentPackageRevisions.id, {
      onDelete: "restrict",
    }),
    savedBy: text("saved_by", { enum: ["writer", "ai"] })
      .notNull()
      .default("writer"),
    trashDeleteId: text("trash_delete_id"),
    // Order Saves by seq, not created_at; transaction-start timestamps can tie or invert
    seq: bigint("seq", { mode: "number" }).notNull().generatedAlwaysAsIdentity(),
    createdAt: createdAt(),
  },
  (table) => [
    check(
      "agent_package_saves_one_owner",
      sql`(${table.userId} IS NULL) <> (${table.projectId} IS NULL)`,
    ),
    index("agent_package_saves_user_folder_seq").on(table.userId, table.folder, table.seq.desc()),
    index("agent_package_saves_project_folder_seq").on(
      table.projectId,
      table.folder,
      table.seq.desc(),
    ),
    index("agent_package_saves_package_revision").on(table.packageRevisionId),
  ],
);

export const agentPackageActionHeads = pgTable(
  "agent_package_action_heads",
  {
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    folder: text("folder").notNull(),
    commandId: uuid("command_id")
      .notNull()
      .references(() => commands.id, { onDelete: "cascade" }),
  },
  (table) => [
    check(
      "agent_package_action_heads_one_owner",
      sql`(${table.userId} IS NULL) <> (${table.projectId} IS NULL)`,
    ),
    uniqueIndex("agent_package_action_heads_user_folder").on(table.userId, table.folder),
    uniqueIndex("agent_package_action_heads_project_folder").on(table.projectId, table.folder),
    index("agent_package_action_heads_command").on(table.commandId),
  ],
);

export const threadAgentBindings = pgTable(
  "thread_agent_bindings",
  {
    threadId: uuid("thread_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    definitionRevisionId: uuid("definition_revision_id").references(
      () => agentDefinitionRevisions.id,
      {
        onDelete: "restrict",
      },
    ),
    configuration: jsonb("configuration").$type<ResolvedAgentConfiguration>().notNull(),
    invocationOverlay: jsonb("invocation_overlay").$type<InvocationOverlay>(),
    invokedSkills: jsonb("invoked_skills")
      .$type<Record<string, RetainedSkillReference>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (table) => [
    check(
      "thread_agent_bindings_configuration_has_agent_graph",
      sql`(${table.configuration} ? 'agents') AND jsonb_typeof(${table.configuration} -> 'agents') = 'object'`,
    ),
  ],
);
