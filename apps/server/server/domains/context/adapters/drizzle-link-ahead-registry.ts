import { parseLinkRef, type TreeListId } from "@meridian/contracts";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { parseRequestId } from "@meridian/contracts/request-id";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { documentLinks, documents, linkAheadRefs, treeNodes } from "@meridian/database/schema";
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
  createTreeReader,
  type DraftLinkChange,
  LIVE_TREE,
  type LinkAheadRegistry,
  loadDocumentAddresses,
  ownerColumns,
  ownerFrom,
  presentListId,
  resolveCanonicalAddress,
  sameCoordinates,
  sameOwner,
  type TreeList,
  type TreeView,
  UnregistrableAheadRefError,
  UnresolvableAddressError,
  writeKeysForLists,
} from "../../tree/index.js";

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
          targetDocumentId: parseRequestId(registration.targetDocumentId),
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
          mount: address.scheme,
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
    for (const { aheadId, address, draftId, requested, targetDocumentId } of resolved) {
      const row = stored.get(aheadId);
      if (!row) throw new Error(`Ahead ref ${aheadId} has no row after its insert`);
      const held = {
        ...row,
        owner: ownerFrom(row),
        scheme: row.mount as ProjectContextTreeScheme,
      };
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
      const tree = createTreeReader(this.db);
      const target = (targetDocumentId ?? null) as DocumentId | null;
      const owner = target ? await tree.ownerOfDocument(target) : null;
      const hinted = owner && sameOwner(owner, address.owner) ? target : null;
      const view = draftId ? { kind: "draft" as const, draftId } : LIVE_TREE;
      const statusOf = async (view: TreeView, id: DocumentId) =>
        (await tree.identityStatus(view, [id])).get(id);
      const idAt = async (view: TreeView, listId: TreeListId) => {
        const found = await tree.resolveDocumentAddress(view, {
          listId,
          path: address.path,
        });
        return found.kind === "found" && found.node.kind === "document"
          ? found.node.document.id
          : null;
      };
      let live: DocumentId | null = null;
      let draft: DocumentId | null = null;
      if (hinted) {
        const status = await statusOf(LIVE_TREE, hinted);
        if (status?.kind === "visible") live = hinted;
        else if (draftId && !row.draftBindings[draftId]) {
          const status = await statusOf(view, hinted);
          if (status?.kind === "visible" && status.existsOnlyInDraft) draft = hinted;
        }
      }
      if (!live && !draft) {
        const listId = await presentListId(tx, address);
        if (!listId) continue;
        live = await idAt(LIVE_TREE, listId);
        if (!live && draftId && !row.draftBindings[draftId]) {
          const id = await idAt(view, listId);
          const status = id ? await statusOf(view, id) : null;
          if (status?.kind === "visible" && status.existsOnlyInDraft) draft = id;
        }
      }
      const pending = and(
        eq(linkAheadRefs.aheadId, aheadId),
        isNull(linkAheadRefs.settledDocumentId),
      );
      if (live) await tx.update(linkAheadRefs).set(settlement(live)).where(pending);
      else if (draft && draftId)
        await tx
          .update(linkAheadRefs)
          .set({
            draftBindings: sql`${linkAheadRefs.draftBindings} || jsonb_build_object(${draftId}::text, ${draft}::text)`,
          })
          .where(pending);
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
    const owner = and(
      projectId ? eq(linkAheadRefs.projectId, projectId) : isNull(linkAheadRefs.projectId),
      userId ? eq(linkAheadRefs.userId, userId) : isNull(linkAheadRefs.userId),
    );
    for (const { draftId, arrivals, departed, returnedFromLive } of changes) {
      if (returnedFromLive.length)
        await tx
          .update(linkAheadRefs)
          .set({
            settledDocumentId: null,
            settledAt: null,
            draftBindings: sql`${linkAheadRefs.draftBindings} || jsonb_build_object(${draftId}::text, ${linkAheadRefs.settledDocumentId})`,
          })
          .where(and(owner, inArray(linkAheadRefs.settledDocumentId, returnedFromLive)));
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
          .where(and(owner, isNull(linkAheadRefs.settledDocumentId), inArray(bound, departed)));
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
      ...new Map(addresses.map((address) => [address.listId, address])).values(),
    ].map((address) => ({
      source_id: address.listId,
      project_id: ownerColumns(address.owner).projectId,
      user_id: ownerColumns(address.owner).userId,
      scheme: address.scheme,
      work_id: address.workId,
      root_thread_id: address.rootThreadId ?? null,
      chat_thread_id: address.chatThreadId ?? null,
    }));
    const draftFilter =
      view.kind === "draft" ? sql`and not (r.draft_bindings ? ${view.draftId}::text)` : sql``;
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
        on r.project_id = a.project_id
        and r.user_id is null and a.user_id is null
        and r.mount = a.scheme
        and r.work_id is not distinct from a.work_id
        and r.root_thread_id is not distinct from a.root_thread_id
        and r.chat_thread_id is not distinct from a.chat_thread_id
      where r.settled_document_id is null
        ${draftFilter}
      union all
      select r.ahead_id::text, r.path, a.source_id::text
      from link_ahead_refs r join arrivals a
        on r.project_id is null and a.project_id is null
        and r.user_id = a.user_id
        and r.mount = a.scheme
        and r.work_id is not distinct from a.work_id
        and r.root_thread_id is not distinct from a.root_thread_id
        and r.chat_thread_id is not distinct from a.chat_thread_id
      where r.settled_document_id is null
        ${draftFilter}`);
    if (pending.length === 0) return 0;
    const reached = await createTreeReader(this.db).resolveDocumentAddresses(
      view,
      pending.map((ref) => ({ listId: ref.source_id as TreeListId, path: ref.path })),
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
        linkKey: documentLinks.linkKey,
        address: documentLinks.address,
        holderProjectId: documents.projectId,
        holderUserId: documents.userId,
      })
      .from(documentLinks)
      .innerJoin(documents, eq(documents.id, documentLinks.sourceDocumentId))
      .innerJoin(treeNodes, eq(treeNodes.id, documentLinks.sourceDocumentId))
      .leftJoin(linkAheadRefs, eq(linkAheadRefs.aheadId, documentLinks.aheadId))
      .where(
        and(
          isNull(documents.inNoViewSince),
          isNull(treeNodes.trashRecord),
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
        const ref = parseLinkRef(row.linkKey);
        const registration = {
          aheadId: row.aheadId,
          address: row.address,
          ...holder,
          ...(ref?.kind === "ahead" && ref.targetDocumentId
            ? { targetDocumentId: ref.targetDocumentId }
            : {}),
        };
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
