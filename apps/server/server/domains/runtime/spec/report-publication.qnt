// Formal specification of Flow's spawn report publication and orphan repair protocol.
//
// Each action is one committed database transaction, matching:
//   - apps/server/server/domains/runtime/spawn/report-publisher.ts
//   - apps/server/server/domains/runtime/spawn/orphan-report-repair.ts
//   - apps/server/server/domains/threads/adapters/drizzle/execution-report-repository.ts
//   - apps/server/server/domains/runtime/adapters/drizzle-run-claim.ts

module report_publication {
  const SERVERS: Set[int]
  const PUBLISH_SKIPS_PENDING_LOCK: bool
  const PUBLISH_IGNORES_DELETED_CALLER: bool
  const REPAIR_IGNORES_CHILD_LOCK: bool
  const REPAIR_SKIPS_OUTCOME_RECHECK: bool

  var childState: str         // "running" | "crashed" | "completed" | "repaired"
  var childLockHolder: int    // 0 if free, else server id holding withExclusiveThread(child)
  var leaseExpired: bool      // heartbeat expired (does NOT mean child is dead while lock is held)
  var reportOutcome: str      // "none" | "complete" | "failed_orphaned"
  var publication: str        // "none" | "pending" | "published"
  var callerDeleted: bool
  var pendingReadBy: Set[int] // servers that saw publication == "pending" outside the lock
  var outcomeTransitions: int
  var publishedCount: int
  var publishedWhileCallerDeleted: bool
  var repairedWhileLive: bool

  action init = all {
    childState' = "running",
    childLockHolder' = 1,
    leaseExpired' = false,
    reportOutcome' = "none",
    publication' = "none",
    callerDeleted' = false,
    pendingReadBy' = Set(),
    outcomeTransitions' = 0,
    publishedCount' = 0,
    publishedWhileCallerDeleted' = false,
    repairedWhileLive' = false,
  }

  // 1. Lease heartbeat expires while the child server is still alive and holding its advisory lock.
  action leaseExpire: bool = all {
    childState == "running",
    not(leaseExpired),
    leaseExpired' = true,
    childState' = childState,
    childLockHolder' = childLockHolder,
    reportOutcome' = reportOutcome,
    publication' = publication,
    callerDeleted' = callerDeleted,
    pendingReadBy' = pendingReadBy,
    outcomeTransitions' = outcomeTransitions,
    publishedCount' = publishedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
    repairedWhileLive' = repairedWhileLive,
  }

  // 2. Live child finishes execution under its exclusive thread lock and marks report pending.
  action childFinish(s: int): bool = all {
    childState == "running",
    childLockHolder == s,
    reportOutcome == "none",
    childState' = "completed",
    childLockHolder' = 0,
    reportOutcome' = "complete",
    publication' = "pending",
    outcomeTransitions' = outcomeTransitions + 1,
    leaseExpired' = leaseExpired,
    callerDeleted' = callerDeleted,
    pendingReadBy' = pendingReadBy,
    publishedCount' = publishedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
    repairedWhileLive' = repairedWhileLive,
  }

  // 3. Child server crashes: Postgres drops its advisory lock, leaving report unfinalized.
  action childCrash(s: int): bool = all {
    childState == "running",
    childLockHolder == s,
    childState' = "crashed",
    childLockHolder' = 0,
    leaseExpired' = true,
    reportOutcome' = reportOutcome,
    publication' = publication,
    outcomeTransitions' = outcomeTransitions,
    callerDeleted' = callerDeleted,
    pendingReadBy' = pendingReadBy,
    publishedCount' = publishedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
    repairedWhileLive' = repairedWhileLive,
  }

  // 4. Orphan repair acquires withExclusiveThread(child) and re-checks report.outcome == null.
  // (orphan-report-repair.ts: repairReport + drizzle-run-claim.ts: withExclusiveThread + execution-report-repository.ts: finalizeOnce)
  action orphanRepair(s: int): bool = {
    val lockAcquired = if (REPAIR_IGNORES_CHILD_LOCK) leaseExpired else (childLockHolder == 0)
    val outcomeUnset = if (REPAIR_SKIPS_OUTCOME_RECHECK) true else (reportOutcome == "none")
    all {
      lockAcquired,
      outcomeUnset,
      childState' = "repaired",
      childLockHolder' = childLockHolder,
      leaseExpired' = leaseExpired,
      reportOutcome' = "failed_orphaned",
      publication' = if (publication == "published") "published" else "pending",
      outcomeTransitions' = outcomeTransitions + 1,
      repairedWhileLive' = (repairedWhileLive or (childState == "running" and childLockHolder != 0)),
      callerDeleted' = callerDeleted,
      pendingReadBy' = pendingReadBy,
      publishedCount' = publishedCount,
      publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
    }
  }

  // 5. Publisher pre-check outside the caller thread lock sees publication == "pending".
  // (report-publisher.ts: publish -> findByExecution)
  action publisherObservePending(s: int): bool = all {
    publication == "pending",
    not(pendingReadBy.contains(s)),
    pendingReadBy' = pendingReadBy.union(Set(s)),
    childState' = childState,
    childLockHolder' = childLockHolder,
    leaseExpired' = leaseExpired,
    reportOutcome' = reportOutcome,
    publication' = publication,
    outcomeTransitions' = outcomeTransitions,
    callerDeleted' = callerDeleted,
    publishedCount' = publishedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
    repairedWhileLive' = repairedWhileLive,
  }

  // 6. Publisher commits under caller thread lock + lockPendingPublication.
  // (report-publisher.ts: publish + execution-report-repository.ts: lockPendingPublication, markPublished)
  action publisherCommit(s: int): bool = {
    val stillPending = if (PUBLISH_SKIPS_PENDING_LOCK) true else (publication == "pending")
    val callerAlive = if (PUBLISH_IGNORES_DELETED_CALLER) true else not(callerDeleted)
    all {
      pendingReadBy.contains(s),
      stillPending,
      callerAlive,
      reportOutcome != "none",
      publication' = "published",
      publishedCount' = publishedCount + 1,
      publishedWhileCallerDeleted' = (publishedWhileCallerDeleted or callerDeleted),
      pendingReadBy' = pendingReadBy.exclude(Set(s)),
      childState' = childState,
      childLockHolder' = childLockHolder,
      leaseExpired' = leaseExpired,
      reportOutcome' = reportOutcome,
      outcomeTransitions' = outcomeTransitions,
      callerDeleted' = callerDeleted,
      repairedWhileLive' = repairedWhileLive,
    }
  }

  // 7. Publisher sees deleted caller under lock and parks publication (leaves it pending).
  action publisherParkDeletedCaller(s: int): bool = all {
    pendingReadBy.contains(s),
    publication == "pending",
    callerDeleted,
    pendingReadBy' = pendingReadBy.exclude(Set(s)),
    childState' = childState,
    childLockHolder' = childLockHolder,
    leaseExpired' = leaseExpired,
    reportOutcome' = reportOutcome,
    publication' = publication,
    outcomeTransitions' = outcomeTransitions,
    callerDeleted' = callerDeleted,
    publishedCount' = publishedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
    repairedWhileLive' = repairedWhileLive,
  }

  // 8. Caller thread deleted or restored.
  action toggleCallerDeleted: bool = all {
    callerDeleted' = not(callerDeleted),
    childState' = childState,
    childLockHolder' = childLockHolder,
    leaseExpired' = leaseExpired,
    reportOutcome' = reportOutcome,
    publication' = publication,
    outcomeTransitions' = outcomeTransitions,
    pendingReadBy' = pendingReadBy,
    publishedCount' = publishedCount,
    publishedWhileCallerDeleted' = publishedWhileCallerDeleted,
    repairedWhileLive' = repairedWhileLive,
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
    leaseExpire,
    toggleCallerDeleted,
  }

  // ---- Invariants ----

  // 1. Report card/event and caller notification are published at most once.
  val invPublishedAtMostOnce: bool =
    publishedCount <= 1

  // 2. Terminal outcome is written at most once (child completion vs. orphan repair never overwrite each other).
  val invTerminalOutcomeOnce: bool =
    outcomeTransitions <= 1

  // 3. Orphan repair never marks a live child holding its physical advisory lock as orphaned.
  val invNoRepairOfLiveChild: bool =
    not(repairedWhileLive)

  // 4. Publication never commits while the caller thread is deleted.
  val invNeverPublishedToDeletedCaller: bool =
    not(publishedWhileCallerDeleted)

  val allInvariants: bool = all {
    invPublishedAtMostOnce,
    invTerminalOutcomeOnce,
    invNoRepairOfLiveChild,
    invNeverPublishedToDeletedCaller,
  }
}

module report_publication_bounded {
  import report_publication(
    SERVERS = Set(1, 2),
    PUBLISH_SKIPS_PENDING_LOCK = false,
    PUBLISH_IGNORES_DELETED_CALLER = false,
    REPAIR_IGNORES_CHILD_LOCK = false,
    REPAIR_SKIPS_OUTCOME_RECHECK = false,
  ).*
}

module report_publication_double_publish_mutant {
  import report_publication(
    SERVERS = Set(1, 2),
    PUBLISH_SKIPS_PENDING_LOCK = true,
    PUBLISH_IGNORES_DELETED_CALLER = false,
    REPAIR_IGNORES_CHILD_LOCK = false,
    REPAIR_SKIPS_OUTCOME_RECHECK = false,
  ).*
}

module report_publication_deleted_caller_mutant {
  import report_publication(
    SERVERS = Set(1, 2),
    PUBLISH_SKIPS_PENDING_LOCK = false,
    PUBLISH_IGNORES_DELETED_CALLER = true,
    REPAIR_IGNORES_CHILD_LOCK = false,
    REPAIR_SKIPS_OUTCOME_RECHECK = false,
  ).*
}

module report_publication_live_repair_mutant {
  import report_publication(
    SERVERS = Set(1, 2),
    PUBLISH_SKIPS_PENDING_LOCK = false,
    PUBLISH_IGNORES_DELETED_CALLER = false,
    REPAIR_IGNORES_CHILD_LOCK = true,
    REPAIR_SKIPS_OUTCOME_RECHECK = false,
  ).*
}

module report_publication_outcome_overwrite_mutant {
  import report_publication(
    SERVERS = Set(1, 2),
    PUBLISH_SKIPS_PENDING_LOCK = false,
    PUBLISH_IGNORES_DELETED_CALLER = false,
    REPAIR_IGNORES_CHILD_LOCK = false,
    REPAIR_SKIPS_OUTCOME_RECHECK = true,
  ).*
}
