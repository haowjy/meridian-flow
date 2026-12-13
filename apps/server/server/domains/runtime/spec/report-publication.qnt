// Formal specification of Flow's spawn report publication and orphan repair protocol.
//
// Each action is one committed database transaction, matching:
//   - apps/server/server/domains/runtime/spawn/report-publisher.ts
//   - apps/server/server/domains/runtime/spawn/orphan-report-repair.ts

module report_publication {
  const SERVERS: Set[int]
  const PUBLISH_SKIPS_PENDING_LOCK: bool
  const PUBLISH_IGNORES_DELETED_CALLER: bool

  var childState: str         // "running" | "crashed" | "completed" | "repaired"
  var childLockHolder: int    // 0 if free, else server id holding withExclusiveThread(child)
  var reportOutcome: str      // "none" | "complete" | "failed_orphaned"
  var publication: str        // "none" | "pending" | "published"
  var callerDeleted: bool
  var deliveryMode: str       // "background_notification" | "inline"
  var noticeWithdrawn: bool
  var pendingReadBy: Set[int] // servers that saw publication == "pending" outside the lock
  var outcomeTransitions: int
  var publishedCount: int
  var notifiedCount: int
  var publishedWhileCallerDeleted: bool

  action init = all {
    childState' = "running",
    childLockHolder' = 1,
    reportOutcome' = "none",
    publication' = "none",
    callerDeleted' = false,
    deliveryMode' = "background_notification",
    noticeWithdrawn' = false,
    pendingReadBy' = Set(),
    outcomeTransitions' = 0,
    publishedCount' = 0,
    notifiedCount' = 0,
    publishedWhileCallerDeleted' = false,
  }

  // 1. Live child finishes execution under its exclusive thread lock and marks report pending.
  action childFinish(s: int): bool = all {
    childState == "running",
    childLockHolder == s,
    reportOutcome == "none",
    childState' = "completed",
    childLockHolder' = 0,
    reportOutcome' = "complete",
    publication' = "pending",
    outcomeTransitions' = outcomeTransitions + 1,
    callerDeleted' = callerDeleted,
    deliveryMode' = deliveryMode,
    noticeWithdrawn' = noticeWithdrawn,
    pendingReadBy' = pendingReadBy,
    publishedCount' = publishedCount,
    notifiedCount' = notifiedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
  }

  // 2. Child server crashes: Postgres drops its advisory lock, leaving report unfinalized.
  action childCrash(s: int): bool = all {
    childState == "running",
    childLockHolder == s,
    childState' = "crashed",
    childLockHolder' = 0,
    reportOutcome' = reportOutcome,
    publication' = publication,
    outcomeTransitions' = outcomeTransitions,
    callerDeleted' = callerDeleted,
    deliveryMode' = deliveryMode,
    noticeWithdrawn' = noticeWithdrawn,
    pendingReadBy' = pendingReadBy,
    publishedCount' = publishedCount,
    notifiedCount' = notifiedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
  }

  // 3. Orphan repair acquires exclusive child lock, checks outcome == null, finalizes as orphaned.
  // (orphan-report-repair.ts: repairReport)
  action orphanRepair(s: int): bool = all {
    childLockHolder == 0,
    childState == "crashed",
    reportOutcome == "none",
    childState' = "repaired",
    childLockHolder' = 0,
    reportOutcome' = "failed_orphaned",
    publication' = "pending",
    outcomeTransitions' = outcomeTransitions + 1,
    callerDeleted' = callerDeleted,
    deliveryMode' = deliveryMode,
    noticeWithdrawn' = noticeWithdrawn,
    pendingReadBy' = pendingReadBy,
    publishedCount' = publishedCount,
    notifiedCount' = notifiedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
  }

  // 4. Publisher pre-check outside the caller thread lock sees publication == "pending".
  // (report-publisher.ts: publish -> findByExecution)
  action publisherObservePending(s: int): bool = all {
    publication == "pending",
    not(pendingReadBy.contains(s)),
    pendingReadBy' = pendingReadBy.union(Set(s)),
    childState' = childState,
    childLockHolder' = childLockHolder,
    reportOutcome' = reportOutcome,
    publication' = publication,
    outcomeTransitions' = outcomeTransitions,
    callerDeleted' = callerDeleted,
    deliveryMode' = deliveryMode,
    noticeWithdrawn' = noticeWithdrawn,
    publishedCount' = publishedCount,
    notifiedCount' = notifiedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
  }

  // 5. Publisher commits under caller thread lock + lockPendingPublication.
  // (report-publisher.ts: publish -> withThreadLock -> lockByIdIncludingDeleted -> lockPendingPublication -> markPublished)
  action publisherCommit(s: int): bool = {
    val stillPending = if (PUBLISH_SKIPS_PENDING_LOCK) true else (publication == "pending")
    val callerAlive = if (PUBLISH_IGNORES_DELETED_CALLER) true else not(callerDeleted)
    val shouldNotify = deliveryMode == "background_notification" and not(noticeWithdrawn)
    all {
      pendingReadBy.contains(s),
      stillPending,
      callerAlive,
      reportOutcome != "none",
      publication' = "published",
      publishedCount' = publishedCount + 1,
      notifiedCount' = if (shouldNotify) notifiedCount + 1 else notifiedCount,
      publishedWhileCallerDeleted' = (publishedWhileCallerDeleted or callerDeleted),
      pendingReadBy' = pendingReadBy.exclude(Set(s)),
      childState' = childState,
      childLockHolder' = childLockHolder,
      reportOutcome' = reportOutcome,
      outcomeTransitions' = outcomeTransitions,
      callerDeleted' = callerDeleted,
      deliveryMode' = deliveryMode,
      noticeWithdrawn' = noticeWithdrawn,
    }
  }

  // 6. Publisher sees deleted caller under lock and parks publication (leaves it pending).
  action publisherParkDeletedCaller(s: int): bool = all {
    pendingReadBy.contains(s),
    publication == "pending",
    callerDeleted,
    pendingReadBy' = pendingReadBy.exclude(Set(s)),
    childState' = childState,
    childLockHolder' = childLockHolder,
    reportOutcome' = reportOutcome,
    publication' = publication,
    outcomeTransitions' = outcomeTransitions,
    callerDeleted' = callerDeleted,
    deliveryMode' = deliveryMode,
    noticeWithdrawn' = noticeWithdrawn,
    publishedCount' = publishedCount,
    notifiedCount' = notifiedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
  }

  // 7. Caller thread deleted or restored.
  action toggleCallerDeleted: bool = all {
    callerDeleted' = not(callerDeleted),
    childState' = childState,
    childLockHolder' = childLockHolder,
    reportOutcome' = reportOutcome,
    publication' = publication,
    outcomeTransitions' = outcomeTransitions,
    deliveryMode' = deliveryMode,
    noticeWithdrawn' = noticeWithdrawn,
    pendingReadBy' = pendingReadBy,
    publishedCount' = publishedCount,
    notifiedCount' = notifiedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
  }

  // 8. Background notification withdrawn before publication.
  action withdrawNotice: bool = all {
    not(noticeWithdrawn),
    noticeWithdrawn' = true,
    childState' = childState,
    childLockHolder' = childLockHolder,
    reportOutcome' = reportOutcome,
    publication' = publication,
    outcomeTransitions' = outcomeTransitions,
    callerDeleted' = callerDeleted,
    deliveryMode' = deliveryMode,
    pendingReadBy' = pendingReadBy,
    publishedCount' = publishedCount,
    notifiedCount' = notifiedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
  }

  action step = any {
    nondet s = SERVERS.oneOf()
    any {
      childFinish(s),
      childCrash(s),
      orphanRepair(s),
      publisherObservePending(s),
      publisherCommit(s),
      publisherParkDeletedCaller(s),
    },
    toggleCallerDeleted,
    withdrawNotice,
  }

  // ---- Invariants ----

  // 1. Report card/event and caller notification are published at most once.
  val invPublishedAtMostOnce: bool =
    publishedCount <= 1 and notifiedCount <= 1

  // 2. Terminal outcome is written at most once (child completion vs. orphan repair never overwrite each other).
  val invTerminalOutcomeOnce: bool =
    outcomeTransitions <= 1

  // 3. Publication never occurs before a terminal outcome exists.
  val invPublishedRequiresTerminal: bool =
    publishedCount > 0 implies (reportOutcome != "none" and publication == "published")

  // 4. Publication never commits while the caller thread is deleted.
  val invNeverPublishedToDeletedCaller: bool =
    not(publishedWhileCallerDeleted)

  val allInvariants: bool = all {
    invPublishedAtMostOnce,
    invTerminalOutcomeOnce,
    invPublishedRequiresTerminal,
    invNeverPublishedToDeletedCaller,
  }
}

module report_publication_bounded {
  import report_publication(
    SERVERS = Set(1, 2),
    PUBLISH_SKIPS_PENDING_LOCK = false,
    PUBLISH_IGNORES_DELETED_CALLER = false,
  ).*
}

module report_publication_double_publish_mutant {
  import report_publication(
    SERVERS = Set(1, 2),
    PUBLISH_SKIPS_PENDING_LOCK = true,
    PUBLISH_IGNORES_DELETED_CALLER = false,
  ).*
}

module report_publication_deleted_caller_mutant {
  import report_publication(
    SERVERS = Set(1, 2),
    PUBLISH_SKIPS_PENDING_LOCK = false,
    PUBLISH_IGNORES_DELETED_CALLER = true,
  ).*
}
