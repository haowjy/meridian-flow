import type { ContextSourceId } from "@meridian/contracts";
import type { ContextUriScheme } from "@meridian/contracts/context-uri";
import { parseRequestId } from "@meridian/contracts/request-id";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { documentLinks, documents, linkAheadRefs } from "@meridian/database/schema";
import { and, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  requireWriteKeys,
  runInRootDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import {
  createNoopEventSink,
  type EventSink,
  emitEvent,
  unknownToEventPayload,
} from "../../observability/index.js";
import {
  type AheadHolder,
  type AheadRecoveryPage,
  type AheadRecoveryProgress,
  type AheadRecoveryScope,
  type AheadRegistration,
  type DraftLinkChange,
  type LinkAheadRegistry,
  UnregistrableAheadRefError,
} from "../ports/link-ahead-registry.js";
import { type TreeList, writeKeysForLists } from "../ports/tree-list-store.js";
import { ownerColumns, ownerFrom } from "../tree/source-owner.js";
import { loadDocumentAddresses, presentSourceId } from "../tree/tree-addresses.js";
import { createTreeReader, LIVE_TREE, type TreeView } from "../tree/tree-view.js";
import {
  resolveCanonicalAddress,
  sameCoordinates,
  UnresolvableAddressError,
} from "./document-address.js";

export type LinkAheadRegistryDeps = { eventSink?: EventSink };

function settlement(documentId: string) {
  return { settledDocumentId: documentId, settledAt: new Date(), draftBindings: {} };
}

export class DrizzleLinkAheadRegistry implements LinkAheadRegistry {
  private readonly eventSink: EventSink;

  constructor(
    private readonly db: Database,
    readonly deps: LinkAheadRegistryDeps,
  ) {
    this.eventSink = deps.eventSink ?? createNoopEventSink();
  }

  private async resolveRegistrations(
    registrations: readonly AheadRegistration[],
    onInvalid: (error: UnregistrableAheadRefError) => void,
  ) {
    const resolved = [];
    for (const registration of registrations) {
      const aheadId = parseRequestId(registration.aheadId);
      try {
        if (!aheadId)
          throw new UnregistrableAheadRefError(
            registration.aheadId,
            registration.address,
            `Invalid ahead id: ${registration.aheadId}`,
          );
        resolved.push({
          aheadId,
          requested: registration.address,
          draftId: registration.draftId,
          address: await resolveCanonicalAddress(currentDrizzleDb(this.db), registration),
        });
      } catch (cause) {
        if (cause instanceof UnregistrableAheadRefError) onInvalid(cause);
        else if (cause instanceof UnresolvableAddressError)
          onInvalid(
            new UnregistrableAheadRefError(
              registration.aheadId,
              registration.address,
              cause.message,
              { cause },
            ),
          );
        else throw cause;
      }
    }
    return resolved;
  }

  private async registerResolved(
    resolved: Awaited<ReturnType<DrizzleLinkAheadRegistry["resolveRegistrations"]>>,
    onInvalid: (error: UnregistrableAheadRefError) => void,
  ): Promise<void> {
    const tx = currentDrizzleDb(this.db);
    const ordered = [...resolved].sort((a, b) => a.aheadId.localeCompare(b.aheadId));
    const ids = ordered.map(({ aheadId }) => aheadId);
    await tx
      .insert(linkAheadRefs)
      .values(
        ordered.map(({ aheadId, address }) => ({
          aheadId,
          ...(ownerColumns(address.owner) as {
            projectId: ProjectId | null;
            userId: UserId | null;
          }),
          scheme: address.scheme,
          workId: address.workId,
          rootThreadId: address.rootThreadId,
          chatThreadId: address.chatThreadId,
          path: address.path,
        })),
      )
      .onConflictDoNothing({ target: linkAheadRefs.aheadId });
    const stored = new Map(
      (await tx.select().from(linkAheadRefs).where(inArray(linkAheadRefs.aheadId, ids))).map(
        (row) => [row.aheadId, row],
      ),
    );
    for (const { aheadId, address, draftId, requested } of resolved) {
      const row = stored.get(aheadId);
      if (!row) throw new Error(`Ahead ref ${aheadId} has no row after its insert`);
      const held = { ...row, owner: ownerFrom(row), scheme: row.scheme as ContextUriScheme };
      if (!sameCoordinates(address, held)) {
        onInvalid(
          new UnregistrableAheadRefError(
            aheadId,
            requested,
            `Ahead ref ${aheadId} was registered for another address`,
          ),
        );
        continue;
      }
      if (row.settledDocumentId) continue;
      const contextSourceId = await presentSourceId(tx, address);
      if (!contextSourceId) continue;
      const tree = createTreeReader(this.db);
      const at = { contextSourceId, path: address.path };
      const live = await tree.resolveDocumentAddress(LIVE_TREE, at);
      if (live.kind === "found" && live.node.kind === "document") {
        await tx
          .update(linkAheadRefs)
          .set(settlement(live.node.document.id))
          .where(and(eq(linkAheadRefs.aheadId, aheadId), isNull(linkAheadRefs.settledDocumentId)));
      } else if (draftId && !row.draftBindings[draftId]) {
        const view = { kind: "draft", draftId } as const;
        const found = await tree.resolveDocumentAddress(view, at);
        if (found.kind !== "found" || found.node.kind !== "document") continue;
        const id = found.node.document.id;
        const status = (await tree.identityStatus(view, [id])).get(id);
        if (status?.kind !== "visible" || !status.existsOnlyInDraft) continue;
        await tx
          .update(linkAheadRefs)
          .set({
            draftBindings: sql`${linkAheadRefs.draftBindings} || jsonb_build_object(${draftId}::text, ${id}::text)`,
          })
          .where(and(eq(linkAheadRefs.aheadId, aheadId), isNull(linkAheadRefs.settledDocumentId)));
      }
    }
  }

  async register(
    registrations: readonly AheadRegistration[],
    options?: { onInvalid?: (error: UnregistrableAheadRefError) => void; skipRegistered?: boolean },
  ): Promise<void> {
    if (registrations.length === 0) return;
    const invalid =
      options?.onInvalid ??
      ((error: UnregistrableAheadRefError) => {
        throw error;
      });
    if (options?.skipRegistered) {
      const known = await currentDrizzleDb(this.db)
        .select({ id: linkAheadRefs.aheadId })
        .from(linkAheadRefs)
        .where(
          inArray(
            linkAheadRefs.aheadId,
            registrations.map((row) => row.aheadId),
          ),
        );
      const existing = new Set(known.map(({ id }) => id as string));
      registrations = registrations.filter((row) => !existing.has(row.aheadId));
    }
    const resolved = await this.resolveRegistrations(registrations, invalid);
    if (resolved.length === 0) return;
    requireWriteKeys(writeKeysForLists(resolved.map(({ address }) => address.owner)));
    await this.registerResolved(resolved, invalid);
  }

  async settleArrivals(documentIds: readonly DocumentId[]): Promise<number> {
    return this.settleInView(documentIds, LIVE_TREE);
  }

  async settleDraftChanges(
    list: TreeList,
    changes: readonly DraftLinkChange[],
    liveArrivals: readonly DocumentId[],
  ): Promise<void> {
    requireWriteKeys(writeKeysForLists([list]));
    const tx = currentDrizzleDb(this.db);
    const { projectId, userId } = ownerColumns(list);
    const applied = new Set(liveArrivals);
    for (const { draftId, arrivals, departed } of changes) {
      if (departed.length) {
        const bound = sql`(${linkAheadRefs.draftBindings} ->> ${draftId}::text)::uuid`;
        const promoted = departed.filter((id) => applied.has(id));
        const isPromoted = promoted.length ? inArray(bound, promoted) : sql`false`;
        await tx
          .update(linkAheadRefs)
          .set({
            settledDocumentId: sql`case when ${isPromoted} then ${bound} end`,
            settledAt: sql`case when ${isPromoted} then now() end`,
            draftBindings: sql`case when ${isPromoted} then '{}'::jsonb else ${linkAheadRefs.draftBindings} - ${draftId}::text end`,
          })
          .where(
            and(
              projectId ? eq(linkAheadRefs.projectId, projectId) : isNull(linkAheadRefs.projectId),
              userId ? eq(linkAheadRefs.userId, userId) : isNull(linkAheadRefs.userId),
              isNull(linkAheadRefs.settledDocumentId),
              inArray(bound, departed),
            ),
          );
      }
      if (arrivals.length) await this.settleInView(arrivals, { kind: "draft", draftId });
    }
  }

  private async settleInView(documentIds: readonly DocumentId[], view: TreeView): Promise<number> {
    const addresses = (
      await loadDocumentAddresses(
        currentDrizzleDb(this.db),
        {
          ids: [...new Set(documentIds)],
        },
        view,
      )
    ).filter((address) => !address.deleted);
    if (addresses.length === 0) return 0;
    requireWriteKeys(writeKeysForLists(addresses.map(({ owner }) => owner)));
    const arrived = new Set(addresses.map(({ documentId }) => documentId));
    const sources = [
      ...new Map(addresses.map((address) => [address.contextSourceId, address])).values(),
    ].map((address) => ({
      source_id: address.contextSourceId,
      project_id: ownerColumns(address.owner).projectId,
      user_id: ownerColumns(address.owner).userId,
      scheme: address.scheme,
      work_id: address.workId,
      root_thread_id: address.rootThreadId ?? null,
      chat_thread_id: address.chatThreadId ?? null,
    }));
    const pending = await currentDrizzleDb(this.db).execute<{
      ahead_id: string;
      path: string;
      source_id: string;
    }>(sql`
      with arrivals as (
        select * from jsonb_to_recordset(${JSON.stringify(sources)}::jsonb) as a(
          source_id uuid, project_id uuid, user_id uuid, scheme text,
          work_id uuid, root_thread_id uuid, chat_thread_id uuid
        )
      )
      select r.ahead_id::text, r.path, a.source_id::text
      from link_ahead_refs r join arrivals a
        on r.project_id is not distinct from a.project_id
        and r.user_id is not distinct from a.user_id and r.scheme = a.scheme
        and r.work_id is not distinct from a.work_id
        and r.root_thread_id is not distinct from a.root_thread_id
        and r.chat_thread_id is not distinct from a.chat_thread_id
      where r.settled_document_id is null
        ${view.kind === "draft" ? sql`and not (r.draft_bindings ? ${view.draftId}::text)` : sql``}`);
    if (pending.length === 0) return 0;
    const reached = await createTreeReader(this.db).resolveDocumentAddresses(
      view,
      pending.map((ref) => ({ contextSourceId: ref.source_id as ContextSourceId, path: ref.path })),
    );
    const settled = new Map<string, string>();
    pending.forEach((ref, index) => {
      const answer = reached[index];
      if (answer?.kind === "found" && answer.node.kind === "document") {
        if (arrived.has(answer.node.document.id as DocumentId))
          settled.set(ref.ahead_id, answer.node.document.id);
      }
    });
    if (settled.size === 0) return 0;
    const [result] = await currentDrizzleDb(this.db).execute<{ count: number }>(sql`
      with settled as (
        update link_ahead_refs r set ${
          view.kind === "live"
            ? sql`settled_document_id = s.document_id, settled_at = now(), draft_bindings = '{}'::jsonb`
            : sql`draft_bindings = r.draft_bindings || jsonb_build_object(${view.draftId}::text, s.document_id)`
        }
        from jsonb_to_recordset(${JSON.stringify(
          [...settled].map(([ahead_id, document_id]) => ({ ahead_id, document_id })),
        )}::jsonb) as s(ahead_id uuid, document_id uuid)
        where r.ahead_id = s.ahead_id and r.settled_document_id is null
        returning r.ahead_id
      ) select count(*)::integer as count from settled`);
    return result?.count ?? 0;
  }

  async registerUnregistered(
    scope: AheadRecoveryScope | undefined,
    page: AheadRecoveryPage,
  ): Promise<AheadRecoveryProgress> {
    const pending = await this.db
      .selectDistinctOn([documentLinks.aheadId], {
        aheadId: documentLinks.aheadId,
        address: documentLinks.address,
        holderProjectId: documents.projectId,
        holderUserId: documents.userId,
      })
      .from(documentLinks)
      .innerJoin(documents, eq(documents.id, documentLinks.sourceDocumentId))
      .leftJoin(linkAheadRefs, eq(linkAheadRefs.aheadId, documentLinks.aheadId))
      .where(
        and(
          isNull(documents.inNoViewSince),
          isNotNull(documentLinks.aheadId),
          isNotNull(documentLinks.address),
          isNull(linkAheadRefs.aheadId),
          scope === undefined ? undefined : eq(documentLinks.sourceDocumentId, scope.documentId),
          page.after ? gt(documentLinks.aheadId, page.after) : undefined,
        ),
      )
      .orderBy(documentLinks.aheadId)
      .limit(page.limit);
    let registered = 0;
    for (const row of pending) {
      if (!row.aheadId || !row.address) continue;
      const holder: AheadHolder = row.holderProjectId
        ? { holderProjectId: row.holderProjectId }
        : { holderUserId: row.holderUserId as UserId };
      try {
        const registration = { aheadId: row.aheadId, address: row.address, ...holder };
        await runInRootDrizzleTransaction(this.db, () => this.register([registration]), {
          label: "ahead.recover",
          writeKeys:
            "holderProjectId" in holder
              ? { projects: [holder.holderProjectId] }
              : { accounts: [holder.holderUserId] },
          retryMissingWriteKeys: true,
        });
        registered++;
      } catch (cause) {
        emitEvent(this.eventSink, {
          level: "warn",
          source: "context.link-ahead",
          name: "AheadRegistrationFailed",
          payload: { aheadId: row.aheadId, ...unknownToEventPayload(cause) },
        });
      }
    }
    const last = pending.at(-1)?.aheadId;
    return { registered, next: pending.length === page.limit && last ? last : null };
  }
}

export function createDrizzleLinkAheadRegistry(
  db: Database,
  deps: LinkAheadRegistryDeps,
): LinkAheadRegistry {
  return new DrizzleLinkAheadRegistry(db, deps);
}
