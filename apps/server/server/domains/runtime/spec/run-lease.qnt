// Formal specification of Flow's run lease, Stop, queued-message hand-back,
// in-chat branching (edit / switch / departure), anchored compaction edit,
// ask publication, crash, lease expiry, and repair protocol ("job under a lease").
//
// Each action is one step the server takes: a committed database transaction, or the
// paid model call itself (never merging two code steps into one), matching:
//   - apps/server/server/domains/runtime/adapters/drizzle-run-claim.ts
//   - apps/server/server/domains/runtime/adapters/drizzle-hand-backs.ts
//   - apps/server/server/domains/runtime/loop/execution/stop-rule.ts
//   - apps/server/server/domains/runtime/loop/delivery/thread-commands.ts
//   - apps/server/server/domains/runtime/loop/delivery/delivery-service.ts
//   - apps/server/server/domains/runtime/loop/delivery/execution-settlement.ts
//   - apps/server/server/domains/runtime/loop/execution/execute-loop.ts
//   - apps/server/server/domains/runtime/loop/execution/execution-finalizer.ts
//   - apps/server/server/domains/runtime/loop/compaction/compaction-phase.ts
//   - apps/server/server/domains/runtime/model-call.ts

module run_lease {
  const SERVERS: Set[int]
  const MSGS: Set[int]
  const COMPACTS: Set[int]
  const PRESSES: Set[int]
  const DISPATCH_USES_EXPIRY_FILTERED_READ: bool
  const CANCEL_BY_TURN_FILTERS_EXPIRY: bool
  const DEPART_RETRACTS_BRANCH_VERSION: bool
  const DEPART_SKIPS_QUEUE_CLEANUP: bool
  const ASK_IGNORES_BRANCH_CANCEL: bool
  const PENDING_ASK_IGNORES_BRANCH_CANCEL: bool
  const NOTIF_IGNORES_BRANCH_DEPARTURE: bool
  const REPLAY_SWITCH_REAPPLIES: bool
  const WITHDRAW_IGNORES_CLAIMED: bool

  type MsgState = {
    admitted: bool,
    seq: int,
    parent: int,           // 0 = root, or a node ID in MSGS union COMPACTS
    ancestors: Set[int],   // write-once root-to-self lineage (includes self)
    isBranchVersion: bool, // true when created as a sibling by branchEdit
    delivered: bool,
    deliveredByExec: int,
    handedBackBy: int,     // >0 for PRESSES requestId, <0 for edit departure, 0 if not handed back
    suspended: bool,       // true when an unanswered committed branch version was suspended
  }

  type CompactState = {
    exists: bool,
    seq: int,
    parent: int,
    ancestors: Set[int],
    status: str,           // "none" | "queued" | "claimed" | "complete" | "cancelled"
    execId: int,           // 0 when unclaimed, >0 when claimed
    controlPending: bool,  // true while its inbox compact control row is unacked
  }

  type LeaseState = {
    present: bool,
    execId: int,
    holder: int,
    holderKind: str,       // "none" | "assistant" | "compaction"
    receipt: Set[int],
    anchorNode: int,       // activeLeaf when the bound turn was reserved
    boundCompactId: int,   // >0 when holderKind == "compaction" and bound to a CompactState
    expired: bool,
    cancelRequested: bool,
    hasBoundTurn: bool,
    dispatched: bool,
    crashed: bool,
    checked: bool,         // beforeDispatch passed; the gateway call has not started yet
  }

  type AskState = {
    status: str,           // "none" | "pending" | "open" | "resolved" | "cancelled"
    continuation: str,     // "none" | "pending" | "claimed" | "cancelled"
    anchorNode: int,       // branch anchor where the ask was opened
    turnExecId: int,
  }

  type NotifState = {
    status: str,           // "none" | "pending" | "adopted" | "retired"
    callerNode: int,       // node in MSGS union COMPACTS on which the child was spawned
  }

  type PressRecord = {
    recorded: bool,
    kind: str,             // "none" | "stop" | "cancel_queue" | "branch_switch"
    handedBack: Set[int],
    answered: Set[int],
    gone: Set[int],
    cancelledExecId: int,
    branchTargetLeafId: int,
  }

  var msgs: int -> MsgState
  var compacts: int -> CompactState
  var activeLeaf: int
  var lease: LeaseState
  var ask: AskState
  var notif: NotifState
  var sessionLockHolder: int
  var nextSeq: int
  var nextExecId: int
  var presses: int -> PressRecord
  var answeredCount: int -> int
  var handedBackCount: int -> int
  var suspendedCount: int -> int
  var committedCancels: Set[int]
  var checkPassedAfterCancel: bool
  var departedMsgAdopted: bool
  var departedNotifAdopted: bool
  var askOpenedAfterCancel: bool
  var askCreatedAfterCancel: bool
  var replayedSwitchMutated: bool
  var withdrewClaimedCompact: bool

  pure val EMPTY_LEASE: LeaseState = {
    present: false,
    execId: 0,
    holder: 0,
    holderKind: "none",
    receipt: Set(),
    anchorNode: 0,
    boundCompactId: 0,
    expired: false,
    cancelRequested: false,
    hasBoundTurn: false,
    dispatched: false,
    crashed: false,
    checked: false,
  }

  pure val EMPTY_MSG: MsgState = {
    admitted: false,
    seq: 0,
    parent: 0,
    ancestors: Set(),
    isBranchVersion: false,
    delivered: false,
    deliveredByExec: 0,
    handedBackBy: 0,
    suspended: false,
  }

  pure val EMPTY_COMPACT: CompactState = {
    exists: false,
    seq: 0,
    parent: 0,
    ancestors: Set(),
    status: "none",
    execId: 0,
    controlPending: false,
  }

  pure val EMPTY_ASK: AskState = {
    status: "none",
    continuation: "none",
    anchorNode: 0,
    turnExecId: 0,
  }

  pure val EMPTY_NOTIF: NotifState = {
    status: "none",
    callerNode: 0,
  }

  pure val EMPTY_PRESS: PressRecord = {
    recorded: false,
    kind: "none",
    handedBack: Set(),
    answered: Set(),
    gone: Set(),
    cancelledExecId: 0,
    branchTargetLeafId: 0,
  }

  // ---- Pure helpers mirroring stop-rule.ts & active-lineage.ts ----

  pure def isCarried(l: LeaseState): bool =
    l.present and l.hasBoundTurn

  pure def takesOn(l: LeaseState, m: int, ms: int -> MsgState): bool =
    l.receipt.contains(m) or (isCarried(l) and ms.get(m).deliveredByExec == l.execId)

  pure def pendingMsgs(ms: int -> MsgState): Set[int] =
    MSGS.filter(m => ms.get(m).admitted and not(ms.get(m).delivered) and ms.get(m).handedBackBy == 0)

  pure def unadoptedPending(l: LeaseState, ms: int -> MsgState): Set[int] =
    pendingMsgs(ms).exclude(l.receipt)

  pure def inConversationRead(m: int, ms: int -> MsgState): bool =
    ms.get(m).admitted and ms.get(m).handedBackBy == 0

  pure def nodeAncestors(nodeId: int, ms: int -> MsgState, cs: int -> CompactState): Set[int] =
    if (nodeId == 0) Set()
    else if (MSGS.contains(nodeId)) ms.get(nodeId).ancestors
    else if (COMPACTS.contains(nodeId)) cs.get(nodeId).ancestors
    else Set()

  pure def isOnLineage(leaf: int, nodeId: int, ms: int -> MsgState, cs: int -> CompactState): bool =
    leaf != 0 and nodeAncestors(leaf, ms, cs).contains(nodeId)

  pure def nodeSeq(nodeId: int, ms: int -> MsgState, cs: int -> CompactState): int =
    if (MSGS.contains(nodeId)) ms.get(nodeId).seq
    else if (COMPACTS.contains(nodeId)) cs.get(nodeId).seq
    else 0

  pure def nodeAlive(nodeId: int, ms: int -> MsgState, cs: int -> CompactState): bool =
    if (MSGS.contains(nodeId)) ms.get(nodeId).admitted and ms.get(nodeId).handedBackBy == 0
    else if (COMPACTS.contains(nodeId)) cs.get(nodeId).exists
    else false

  pure def subtreeLeaf(target: int, ms: int -> MsgState, cs: int -> CompactState): int = {
    val candidates = MSGS.union(COMPACTS).filter(n =>
      nodeAlive(n, ms, cs) and nodeAncestors(n, ms, cs).contains(target)
    )
    candidates.fold(target, (best, n) =>
      if (nodeSeq(n, ms, cs) > nodeSeq(best, ms, cs)) n else best
    )
  }

  pure def hasSiblings(m: int, ms: int -> MsgState): bool =
    ms.get(m).isBranchVersion or MSGS.exists(other =>
      other != m
        and ms.get(other).admitted
        and ms.get(other).handedBackBy == 0
        and ms.get(other).parent == ms.get(m).parent
    )

  pure def hasQueuedCompactOnLineage(leaf: int, ms: int -> MsgState, cs: int -> CompactState): bool =
    COMPACTS.exists(c =>
      cs.get(c).exists
        and cs.get(c).status == "queued"
        and cs.get(c).execId == 0
        and cs.get(c).controlPending
        and isOnLineage(leaf, c, ms, cs)
    )

  // Shared branch-departure classification (design.md §4.1):
  // - Messages in an assistant turn's receipt stay with that dying assistant turn (same as Stop).
  // - All other pending messages (plus any in a compaction receipt) are retired on departure:
  //   committed branch versions (turns with siblings) are suspended; ordinary queued follow-ups are handed back.
  pure def departCandidates(l: LeaseState, ms: int -> MsgState): Set[int] =
    if (DEPART_SKIPS_QUEUE_CLEANUP) Set()
    else pendingMsgs(ms).filter(m =>
      not(l.receipt.contains(m)) or (l.present and l.holderKind == "compaction")
    )

  pure def departToSuspend(l: LeaseState, ms: int -> MsgState): Set[int] =
    if (DEPART_RETRACTS_BRANCH_VERSION) Set()
    else departCandidates(l, ms).filter(m => hasSiblings(m, ms))

  pure def departToHandBack(l: LeaseState, ms: int -> MsgState): Set[int] =
    departCandidates(l, ms).exclude(departToSuspend(l, ms))

  pure def cancelQueuedCompacts(cs: int -> CompactState): int -> CompactState =
    COMPACTS.mapBy(c =>
      if (cs.get(c).status == "queued" and cs.get(c).execId == 0) {
        ...cs.get(c),
        status: "cancelled",
        controlPending: false,
      } else {
        cs.get(c)
      }
    )

  pure def cancelLiveAsk(a: AskState): AskState = {
    ...a,
    status: if (a.status == "pending" or a.status == "open") "cancelled" else a.status,
    continuation: if (a.continuation == "pending") "cancelled" else a.continuation,
  }

  // ---- Initialization ----

  action init = all {
    msgs' = MSGS.mapBy(_ => EMPTY_MSG),
    compacts' = COMPACTS.mapBy(_ => EMPTY_COMPACT),
    activeLeaf' = 0,
    lease' = EMPTY_LEASE,
    ask' = EMPTY_ASK,
    notif' = EMPTY_NOTIF,
    sessionLockHolder' = 0,
    nextSeq' = 1,
    nextExecId' = 1,
    presses' = PRESSES.mapBy(_ => EMPTY_PRESS),
    answeredCount' = MSGS.mapBy(_ => 0),
    handedBackCount' = MSGS.mapBy(_ => 0),
    suspendedCount' = MSGS.mapBy(_ => 0),
    committedCancels' = Set(),
    checkPassedAfterCancel' = false,
    departedMsgAdopted' = false,
    departedNotifAdopted' = false,
    askOpenedAfterCancel' = false,
    askCreatedAfterCancel' = false,
    replayedSwitchMutated' = false,
    withdrewClaimedCompact' = false,
  }

  // ---- Actions (one per DB transaction) ----

  // 1. Admit a writer message into the inbox on the active leaf (user-turn-admission.ts / drizzle-inbox.ts)
  action admit(m: int): bool = all {
    not(msgs.get(m).admitted),
    msgs' = msgs.set(m, {
      admitted: true,
      seq: nextSeq,
      parent: activeLeaf,
      ancestors: nodeAncestors(activeLeaf, msgs, compacts).union(Set(m)),
      isBranchVersion: false,
      delivered: false,
      deliveredByExec: 0,
      handedBackBy: 0,
      suspended: false,
    }),
    activeLeaf' = m,
    nextSeq' = nextSeq + 1,
    // A writer message resolves an open ask atomically with enqueue (delivery.md).
    ask' = if (ask.status == "open") { ...ask, status: "resolved", continuation: "none" } else ask,
    compacts' = compacts,
    lease' = lease,
    sessionLockHolder' = sessionLockHolder,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 2. Wake and claim the run lease (drizzle-run-claim.ts: startExecution)
  // Requires session advisory lock to be free and no stale lease row remaining.
  action wakeAndClaim(s: int): bool = all {
    sessionLockHolder == 0,
    not(lease.present),
    sessionLockHolder' = s,
    lease' = {
      present: true,
      execId: nextExecId,
      holder: s,
      holderKind: "none",
      receipt: Set(),
      anchorNode: 0,
      boundCompactId: 0,
      expired: false,
      cancelRequested: false,
      hasBoundTurn: false,
      dispatched: false,
      crashed: false,
      checked: false,
    },
    nextExecId' = nextExecId + 1,
    msgs' = msgs,
    compacts' = compacts,
    activeLeaf' = activeLeaf,
    ask' = ask,
    nextSeq' = nextSeq,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 3. Reserve initial assistant turn and bind adopted messages (or owed ask continuation / child notification)
  // (delivery-service.ts: startBoundary -> commitReservation -> bindTurn)
  action reserveAssistant(s: int): bool = {
    val batch = pendingMsgs(msgs)
    val notifPending = notif.status == "pending"
    val notifOnPath = notifPending and isOnLineage(activeLeaf, notif.callerNode, msgs, compacts)
    val notifAdopts = notifPending and (NOTIF_IGNORES_BRANCH_DEPARTURE or notifOnPath)
    val adoptsOffPath = batch.exists(m => not(isOnLineage(activeLeaf, m, msgs, compacts)))
    val adoptsOffPathNotif = notifAdopts and not(notifOnPath)
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      not(lease.hasBoundTurn),
      not(lease.cancelRequested),
      ask.status != "open",
      not(hasQueuedCompactOnLineage(activeLeaf, msgs, compacts)),
      batch.size() > 0 or ask.continuation == "pending" or notifAdopts,
      activeLeaf != 0,
      lease' = {
        ...lease,
        holderKind: "assistant",
        hasBoundTurn: true,
        anchorNode: activeLeaf,
        boundCompactId: 0,
        receipt: batch,
        dispatched: false,
      },
      ask' = if (ask.continuation == "pending") { ...ask, continuation: "claimed" } else ask,
      notif' = if (notifAdopts) { ...notif, status: "adopted" }
        else if (notifPending and not(notifOnPath)) { ...notif, status: "retired" }
        else notif,
      departedMsgAdopted' = (departedMsgAdopted or adoptsOffPath),
      departedNotifAdopted' = (departedNotifAdopted or adoptsOffPathNotif),
      msgs' = msgs,
      compacts' = compacts,
      activeLeaf' = activeLeaf,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
      askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 4a. Reserve start-time compaction placeholder (may carry waiting messages in receipt)
  // (delivery-service.ts: startBoundary -> commitReservation for compaction)
  action reserveCompaction(s: int, c: int): bool = {
    val batch = pendingMsgs(msgs)
    val newAncestors = nodeAncestors(activeLeaf, msgs, compacts).union(Set(c))
    val adoptsOffPath = batch.exists(m => not(newAncestors.contains(m)))
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      not(lease.hasBoundTurn),
      not(lease.cancelRequested),
      ask.status != "open",
      not(hasQueuedCompactOnLineage(activeLeaf, msgs, compacts)),
      not(compacts.get(c).exists),
      activeLeaf != 0,
      compacts' = compacts.set(c, {
        exists: true,
        seq: nextSeq,
        parent: activeLeaf,
        ancestors: newAncestors,
        status: "claimed",
        execId: lease.execId,
        controlPending: false,
      }),
      activeLeaf' = c,
      nextSeq' = nextSeq + 1,
      lease' = {
        ...lease,
        holderKind: "compaction",
        hasBoundTurn: true,
        anchorNode: c,
        boundCompactId: c,
        receipt: batch,
        dispatched: false,
      },
      departedMsgAdopted' = (departedMsgAdopted or adoptsOffPath),
      msgs' = msgs,
      ask' = ask,
      sessionLockHolder' = sessionLockHolder,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 4b. Claim an unclaimed queued anchored /compact turn on the active lineage (design.md §4.3)
  // Leaves any writer messages chained after the anchor for the successor assistant turn.
  action claimAnchoredCompaction(s: int, c: int): bool = all {
    lease.present,
    lease.holder == s,
    not(lease.crashed),
    not(lease.hasBoundTurn),
    not(lease.cancelRequested),
    ask.status != "open",
    compacts.get(c).exists,
    compacts.get(c).status == "queued",
    compacts.get(c).execId == 0,
    compacts.get(c).controlPending,
    isOnLineage(activeLeaf, c, msgs, compacts),
    compacts' = compacts.set(c, {
      ...compacts.get(c),
      status: "claimed",
      execId: lease.execId,
      controlPending: false,
    }),
    lease' = {
      ...lease,
      holderKind: "compaction",
      hasBoundTurn: true,
      anchorNode: c,
      boundCompactId: c,
      receipt: Set(),
      dispatched: false,
    },
    msgs' = msgs,
    activeLeaf' = activeLeaf,
    ask' = ask,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 5. Adopt waiting messages or child notification at a boundary into a successor assistant turn
  // (delivery-service.ts: continueBoundary -> commitAdoption)
  action adoptAtBoundary(s: int): bool = {
    val newlyAdopted = unadoptedPending(lease, msgs)
    val notifPending = notif.status == "pending"
    val notifOnPath = notifPending and isOnLineage(activeLeaf, notif.callerNode, msgs, compacts)
    val notifAdopts = notifPending and (NOTIF_IGNORES_BRANCH_DEPARTURE or notifOnPath)
    val adoptsOffPath = newlyAdopted.exists(m => not(isOnLineage(activeLeaf, m, msgs, compacts)))
    val adoptsOffPathNotif = notifAdopts and not(notifOnPath)
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      lease.hasBoundTurn,
      lease.holderKind == "assistant",
      not(lease.cancelRequested),
      ask.status != "open",
      newlyAdopted.size() > 0 or notifAdopts,
      lease' = {
        ...lease,
        receipt: lease.receipt.union(newlyAdopted),
        dispatched: false,
      },
      notif' = if (notifAdopts) { ...notif, status: "adopted" }
        else if (notifPending and not(notifOnPath)) { ...notif, status: "retired" }
        else notif,
      departedMsgAdopted' = (departedMsgAdopted or adoptsOffPath),
      departedNotifAdopted' = (departedNotifAdopted or adoptsOffPathNotif),
      msgs' = msgs,
      compacts' = compacts,
      activeLeaf' = activeLeaf,
      ask' = ask,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
      askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 6a. Pre-dispatch check (execute-loop.ts: beforeDispatch -> cancellationRequested -> readOwned).
  // Fixed (5eff562835): readOwned(lease) sees cancelRequested whatever the expiry.
  // Buggy (pre-5eff562835, p2315): read(threadId) filtered expiresAt > now, so an expired
  // lease looked "asleep" and hid cancelRequested = true.
  action preDispatchCheck(s: int): bool = all {
    lease.present,
    lease.holder == s,
    not(lease.crashed),
    lease.hasBoundTurn,
    lease.holderKind == "assistant",
    not(lease.dispatched),
    not(lease.checked),
    if (DISPATCH_USES_EXPIRY_FILTERED_READ) (lease.expired or not(lease.cancelRequested)) else not(lease.cancelRequested),
    lease' = { ...lease, checked: true },
    checkPassedAfterCancel' = (checkPassedAfterCancel or committedCancels.contains(lease.execId)),
    msgs' = msgs,
    compacts' = compacts,
    activeLeaf' = activeLeaf,
    ask' = ask,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 6b. The paid gateway call (model-call.ts: gateway.stream after beforeDispatch). A cancel
  // committed between 6a and 6b still lets this call start; the heartbeat abort ends it.
  action dispatchModelCall(s: int): bool = all {
    lease.present,
    lease.holder == s,
    not(lease.crashed),
    lease.checked,
    lease' = { ...lease, dispatched: true, checked: false },
    msgs' = msgs,
    compacts' = compacts,
    activeLeaf' = activeLeaf,
    ask' = ask,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 7a. Store the reply and acknowledge its receipt; the lease stays held
  // (execution-settlement.ts: ackWithResponse)
  action completeResponse(s: int): bool = {
    val toAck = lease.receipt
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      lease.hasBoundTurn,
      lease.holderKind == "assistant",
      lease.dispatched,
      msgs' = MSGS.mapBy(m =>
        if (toAck.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          deliveredByExec: lease.execId,
        } else {
          msgs.get(m)
        }
      ),
      answeredCount' = MSGS.mapBy(m =>
        if (toAck.contains(m)) answeredCount.get(m) + 1 else answeredCount.get(m)
      ),
      lease' = { ...lease, receipt: Set(), dispatched: false },
      compacts' = compacts,
      activeLeaf' = activeLeaf,
      ask' = ask,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 7b. Finalize the turn and release the lease, in a later transaction
  // (execution-settlement.ts: settleClosed -> settleTerminal -> release)
  action closeExecution(s: int): bool = all {
    lease.present,
    lease.holder == s,
    not(lease.crashed),
    lease.hasBoundTurn,
    lease.holderKind == "assistant",
    not(lease.dispatched),
    not(lease.checked),
    lease.receipt.size() == 0,
    lease' = EMPTY_LEASE,
    sessionLockHolder' = 0,
    msgs' = msgs,
    compacts' = compacts,
    activeLeaf' = activeLeaf,
    ask' = if (ask.status == "pending" and ask.turnExecId == lease.execId) {
      ...ask,
      status: "cancelled",
      continuation: "none",
    } else ask,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 7b2. Request (create or extend) a pending ask during tool dispatch
  // (ask-service.ts: request under lockThreadAsRuntime).
  // Admitted iff the run owns an uncancelled lease and its asking turn is on the active lineage.
  action requestPendingAsk(s: int): bool = {
    val canCreate =
      if (PENDING_ASK_IGNORES_BRANCH_CANCEL) true
      else (not(lease.cancelRequested) and isOnLineage(activeLeaf, lease.anchorNode, msgs, compacts))
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      lease.hasBoundTurn,
      lease.holderKind == "assistant",
      lease.dispatched,
      ask.status != "open",
      ask.status != "pending" or ask.turnExecId == lease.execId,
      ask' = if (canCreate) {
        status: "pending",
        continuation: "none",
        anchorNode: lease.anchorNode,
        turnExecId: lease.execId,
      } else ask,
      askCreatedAfterCancel' =
        (askCreatedAfterCancel or (canCreate and committedCancels.contains(lease.execId))),
      lease' = lease,
      sessionLockHolder' = sessionLockHolder,
      msgs' = msgs,
      compacts' = compacts,
      activeLeaf' = activeLeaf,
      notif' = notif,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      departedNotifAdopted' = departedNotifAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    }
  }

  // 7c. Finalize an assistant turn attempting to publish a pending ask
  // (execution-finalizer.ts: finalizeExecution with cause = "asked").
  // Under the thread lock, ask publication is allowed iff !cancelRequested && turn on active lineage.
  action finalizeAsk(s: int): bool = {
    val toAck = lease.receipt
    val canPublish =
      if (ASK_IGNORES_BRANCH_CANCEL) true
      else (not(lease.cancelRequested) and isOnLineage(activeLeaf, lease.anchorNode, msgs, compacts))
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      lease.hasBoundTurn,
      lease.holderKind == "assistant",
      lease.dispatched,
      ask.status == "pending",
      ask.turnExecId == lease.execId,
      msgs' = MSGS.mapBy(m =>
        if (toAck.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          deliveredByExec: lease.execId,
        } else {
          msgs.get(m)
        }
      ),
      answeredCount' = MSGS.mapBy(m =>
        if (toAck.contains(m)) answeredCount.get(m) + 1 else answeredCount.get(m)
      ),
      ask' = if (canPublish) {
        status: "open",
        continuation: "none",
        anchorNode: lease.anchorNode,
        turnExecId: lease.execId,
      } else {
        status: "cancelled",
        continuation: "none",
        anchorNode: lease.anchorNode,
        turnExecId: lease.execId,
      },
      askOpenedAfterCancel' =
        (askOpenedAfterCancel or (canPublish and committedCancels.contains(lease.execId))),
      lease' = EMPTY_LEASE,
      sessionLockHolder' = 0,
      compacts' = compacts,
      activeLeaf' = activeLeaf,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 7d. Writer submits a structured answer to an open ask, creating an owed continuation.
  action resolveAskStructured: bool = all {
    ask.status == "open",
    ask' = { ...ask, status: "resolved", continuation: "pending" },
    msgs' = msgs,
    compacts' = compacts,
    activeLeaf' = activeLeaf,
    lease' = lease,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 8. Cancel and close when cancelRequested is observed by the live holder
  // (execute-loop.ts: cancelExit -> execution-settlement.ts: settleTerminal + acknowledgeFailedReply)
  action cancelAndClose(s: int): bool = {
    val ackReceipt = if (lease.hasBoundTurn and lease.holderKind == "assistant") lease.receipt else Set()
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      lease.cancelRequested,
      msgs' = MSGS.mapBy(m =>
        if (ackReceipt.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          deliveredByExec: lease.execId,
        } else {
          msgs.get(m)
        }
      ),
      answeredCount' = MSGS.mapBy(m =>
        if (ackReceipt.contains(m)) answeredCount.get(m) + 1 else answeredCount.get(m)
      ),
      compacts' = if (lease.hasBoundTurn and lease.holderKind == "compaction" and lease.boundCompactId != 0)
        compacts.set(lease.boundCompactId, { ...compacts.get(lease.boundCompactId), status: "cancelled" })
      else compacts,
      lease' = EMPTY_LEASE,
      sessionLockHolder' = 0,
      activeLeaf' = activeLeaf,
      ask' = if (not(PENDING_ASK_IGNORES_BRANCH_CANCEL) and ask.status == "pending" and ask.turnExecId == lease.execId) {
        ...ask,
        status: "cancelled",
        continuation: "none",
      } else ask,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 9. Compaction completes and either transitions to successor assistant turn or ends
  // (compaction-phase.ts + delivery-service.ts: commitAdoption for placeholder)
  action compactionCommit(s: int): bool = {
    val nextBatch = lease.receipt.union(unadoptedPending(lease, msgs))
    val adoptsOffPath = nextBatch.exists(m => not(isOnLineage(activeLeaf, m, msgs, compacts)))
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      lease.hasBoundTurn,
      lease.holderKind == "compaction",
      not(lease.cancelRequested),
      compacts' = if (lease.boundCompactId != 0)
        compacts.set(lease.boundCompactId, { ...compacts.get(lease.boundCompactId), status: "complete" })
      else compacts,
      if (nextBatch.size() > 0 and ask.status != "open") all {
        lease' = {
          ...lease,
          holderKind: "assistant",
          boundCompactId: 0,
          anchorNode: activeLeaf,
          receipt: nextBatch,
          dispatched: false,
        },
        sessionLockHolder' = sessionLockHolder,
        departedMsgAdopted' = (departedMsgAdopted or adoptsOffPath),
      } else all {
        lease' = EMPTY_LEASE,
        sessionLockHolder' = 0,
        departedMsgAdopted' = departedMsgAdopted,
      },
      msgs' = msgs,
      activeLeaf' = activeLeaf,
      ask' = ask,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 10. Press Stop (local or remote): thread-commands.ts stop -> stop-rule.ts decideStop
  // Committed branch versions covered by Stop are suspended rather than retracted;
  // unclaimed queued compactions are cancelled.
  action pressStop(p: int, seenThrough: int, seenExecId: int): bool = {
    val covered = MSGS.filter(m => msgs.get(m).admitted and msgs.get(m).seq <= seenThrough)
    val later = MSGS.filter(m => msgs.get(m).admitted and not(covered.contains(m)))
    val carried = isCarried(lease)
    val cancels =
      carried
        and (lease.execId == seenExecId or covered.exists(m => takesOn(lease, m, msgs)))
        and not(later.exists(m => takesOn(lease, m, msgs)))
    val gone = covered.filter(m => msgs.get(m).handedBackBy != 0)
    val retireable = covered.filter(m =>
      msgs.get(m).handedBackBy == 0
        and not(msgs.get(m).delivered)
        and (
          not(lease.receipt.contains(m))
          or (cancels and lease.holderKind == "compaction")
        )
    )
    val toSuspend =
      if (DEPART_RETRACTS_BRANCH_VERSION) Set()
      else retireable.filter(m => hasSiblings(m, msgs))
    val handBack = retireable.exclude(toSuspend)
    val answered = covered.exclude(gone).exclude(handBack).exclude(toSuspend)
    val cancelId = if (cancels) lease.execId else 0
    all {
      not(presses.get(p).recorded),
      presses' = presses.set(p, {
        recorded: true,
        kind: "stop",
        handedBack: handBack,
        answered: answered,
        gone: gone,
        cancelledExecId: cancelId,
        branchTargetLeafId: 0,
      }),
      msgs' = MSGS.mapBy(m =>
        if (handBack.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          handedBackBy: p,
        } else if (toSuspend.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          suspended: true,
        } else {
          msgs.get(m)
        }
      ),
      handedBackCount' = MSGS.mapBy(m =>
        if (handBack.contains(m)) handedBackCount.get(m) + 1 else handedBackCount.get(m)
      ),
      suspendedCount' = MSGS.mapBy(m =>
        if (toSuspend.contains(m)) suspendedCount.get(m) + 1 else suspendedCount.get(m)
      ),
      compacts' = COMPACTS.mapBy(c =>
        if (compacts.get(c).status == "queued" and compacts.get(c).execId == 0 and compacts.get(c).seq <= seenThrough) {
          ...compacts.get(c),
          status: "cancelled",
          controlPending: false,
        } else {
          compacts.get(c)
        }
      ),
      lease' = if (lease.present) {
        ...lease,
        receipt: lease.receipt.exclude(handBack).exclude(toSuspend),
        cancelRequested: lease.cancelRequested or cancels,
      } else {
        lease
      },
      committedCancels' = if (cancels) committedCancels.union(Set(lease.execId)) else committedCancels,
      activeLeaf' = activeLeaf,
      ask' = ask,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      answeredCount' = answeredCount,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 11. Replay a previously recorded Stop/CancelQueue request (idempotent)
  action replayPress(p: int): bool = all {
    presses.get(p).recorded,
    presses.get(p).kind != "branch_switch",
    msgs' = msgs,
    compacts' = compacts,
    activeLeaf' = activeLeaf,
    lease' = lease,
    ask' = ask,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 12. Cancel queue (handBack by message ids, never cancels execution, never retracts branch versions)
  // (thread-commands.ts: handBack -> stop-rule.ts: decideHandBack(..., cancels=false))
  action cancelQueue(p: int, target: int): bool = {
    val covered = if (msgs.get(target).admitted) Set(target) else Set()
    val gone = covered.filter(m => msgs.get(m).handedBackBy != 0)
    val handBack = covered.filter(m =>
      msgs.get(m).handedBackBy == 0
        and not(msgs.get(m).delivered)
        and not(lease.receipt.contains(m))
        and (DEPART_RETRACTS_BRANCH_VERSION or not(hasSiblings(m, msgs)))
    )
    val answered = covered.exclude(gone).exclude(handBack)
    all {
      not(presses.get(p).recorded),
      presses' = presses.set(p, {
        recorded: true,
        kind: "cancel_queue",
        handedBack: handBack,
        answered: answered,
        gone: gone,
        cancelledExecId: 0,
        branchTargetLeafId: 0,
      }),
      msgs' = MSGS.mapBy(m =>
        if (handBack.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          handedBackBy: p,
        } else {
          msgs.get(m)
        }
      ),
      handedBackCount' = MSGS.mapBy(m =>
        if (handBack.contains(m)) handedBackCount.get(m) + 1 else handedBackCount.get(m)
      ),
      compacts' = compacts,
      activeLeaf' = activeLeaf,
      lease' = lease,
      ask' = ask,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      answeredCount' = answeredCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 13. Send now (thread-commands.ts: sendNow -> stop-rule.ts: decideSendNow)
  action sendNow(seenThrough: int, seenExecId: int, waitingMsg: int): bool = {
    val carried = isCarried(lease)
    val cancels =
      carried
        and lease.execId == seenExecId
        and not(MSGS.exists(m =>
          msgs.get(m).admitted
            and (m == waitingMsg or msgs.get(m).seq > seenThrough)
            and takesOn(lease, m, msgs)
        ))
    all {
      carried,
      lease' = { ...lease, cancelRequested: lease.cancelRequested or cancels },
      committedCancels' = if (cancels) committedCancels.union(Set(lease.execId)) else committedCancels,
      msgs' = msgs,
      compacts' = compacts,
      activeLeaf' = activeLeaf,
      ask' = ask,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 13b. Cancel by turn / lineage requestCancel (drizzle-run-claim.ts: cancelExecution, requestCancel)
  // When CANCEL_BY_TURN_FILTERS_EXPIRY is true (mutant), WHERE expires_at > now() skips
  // an expired-but-live lease row so cancelRequested stays false even though cancel was issued.
  action cancelByTurn: bool = {
    val updated = if (CANCEL_BY_TURN_FILTERS_EXPIRY) not(lease.expired) else true
    all {
      isCarried(lease),
      not(lease.crashed),
      lease' = { ...lease, cancelRequested: (lease.cancelRequested or updated) },
      committedCancels' = committedCancels.union(Set(lease.execId)),
      msgs' = msgs,
      compacts' = compacts,
      activeLeaf' = activeLeaf,
      ask' = ask,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 14. Edit an earlier writer message (POST /messages with editOfTurnId, design.md §4.1-4.2)
  // Departs the active branch and inserts a new sibling at targetMsg.parent as the active leaf.
  action branchEdit(targetMsg: int, newMsg: int): bool = {
    val targetParent = msgs.get(targetMsg).parent
    val newAncestors = nodeAncestors(targetParent, msgs, compacts).union(Set(newMsg))
    val toSuspend = departToSuspend(lease, msgs)
    val toHandBack = departToHandBack(lease, msgs)
    val handBackTag = 0 - newMsg
    all {
      msgs.get(targetMsg).admitted,
      msgs.get(targetMsg).handedBackBy == 0,
      msgs.get(targetMsg).delivered
        or (lease.present and lease.hasBoundTurn and lease.holderKind == "assistant" and lease.receipt.contains(targetMsg)),
      not(msgs.get(newMsg).admitted),
      msgs' = MSGS.mapBy(m =>
        if (m == newMsg) {
          admitted: true,
          seq: nextSeq,
          parent: targetParent,
          ancestors: newAncestors,
          isBranchVersion: true,
          delivered: false,
          deliveredByExec: 0,
          handedBackBy: 0,
          suspended: false,
        } else if (toSuspend.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          suspended: true,
        } else if (toHandBack.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          handedBackBy: handBackTag,
        } else {
          msgs.get(m)
        }
      ),
      handedBackCount' = MSGS.mapBy(m =>
        if (toHandBack.contains(m)) handedBackCount.get(m) + 1 else handedBackCount.get(m)
      ),
      suspendedCount' = MSGS.mapBy(m =>
        if (toSuspend.contains(m)) suspendedCount.get(m) + 1 else suspendedCount.get(m)
      ),
      compacts' = cancelQueuedCompacts(compacts),
      ask' = cancelLiveAsk(ask),
      notif' = if (
        not(NOTIF_IGNORES_BRANCH_DEPARTURE)
          and notif.status == "pending"
          and not(isOnLineage(targetParent, notif.callerNode, msgs, compacts))
      ) { ...notif, status: "retired" } else notif,
      lease' = if (lease.present) {
        ...lease,
        receipt: lease.receipt.exclude(toSuspend).exclude(toHandBack),
        cancelRequested: true,
      } else {
        lease
      },
      committedCancels' = if (lease.present) committedCancels.union(Set(lease.execId)) else committedCancels,
      activeLeaf' = newMsg,
      nextSeq' = nextSeq + 1,
      sessionLockHolder' = sessionLockHolder,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
      departedNotifAdopted' = departedNotifAdopted,
      askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 15. Edit a terminal /compact turn (POST /controls with editOfTurnId, design.md §4.3)
  // Departs the active branch and inserts a queued sibling compaction turn as the active leaf.
  action compactEdit(targetC: int, newC: int): bool = {
    val targetParent = compacts.get(targetC).parent
    val newAncestors = nodeAncestors(targetParent, msgs, compacts).union(Set(newC))
    val toSuspend = departToSuspend(lease, msgs)
    val toHandBack = departToHandBack(lease, msgs)
    val handBackTag = 0 - newC
    val afterDepartCompacts = cancelQueuedCompacts(compacts)
    all {
      compacts.get(targetC).exists,
      compacts.get(targetC).status == "complete" or compacts.get(targetC).status == "cancelled",
      not(compacts.get(newC).exists),
      msgs' = MSGS.mapBy(m =>
        if (toSuspend.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          suspended: true,
        } else if (toHandBack.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          handedBackBy: handBackTag,
        } else {
          msgs.get(m)
        }
      ),
      handedBackCount' = MSGS.mapBy(m =>
        if (toHandBack.contains(m)) handedBackCount.get(m) + 1 else handedBackCount.get(m)
      ),
      suspendedCount' = MSGS.mapBy(m =>
        if (toSuspend.contains(m)) suspendedCount.get(m) + 1 else suspendedCount.get(m)
      ),
      compacts' = afterDepartCompacts.set(newC, {
        exists: true,
        seq: nextSeq,
        parent: targetParent,
        ancestors: newAncestors,
        status: "queued",
        execId: 0,
        controlPending: true,
      }),
      ask' = cancelLiveAsk(ask),
      notif' = if (
        not(NOTIF_IGNORES_BRANCH_DEPARTURE)
          and notif.status == "pending"
          and not(isOnLineage(targetParent, notif.callerNode, msgs, compacts))
      ) { ...notif, status: "retired" } else notif,
      lease' = if (lease.present) {
        ...lease,
        receipt: lease.receipt.exclude(toSuspend).exclude(toHandBack),
        cancelRequested: true,
      } else {
        lease
      },
      committedCancels' = if (lease.present) committedCancels.union(Set(lease.execId)) else committedCancels,
      activeLeaf' = newC,
      nextSeq' = nextSeq + 1,
      sessionLockHolder' = sessionLockHolder,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
      departedNotifAdopted' = departedNotifAdopted,
      askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 16. Withdraw a /compact control (design.md §4.3)
  // Before claim (execId == 0): acks control and cancels the queued compaction turn.
  // After claim (execId != 0): returns already_started without cancelling.
  action withdrawCompact(c: int): bool = all {
    compacts.get(c).exists,
    compacts.get(c).status == "queued" or compacts.get(c).status == "claimed",
    if (compacts.get(c).execId == 0) all {
      compacts' = compacts.set(c, {
        ...compacts.get(c),
        status: "cancelled",
        controlPending: false,
      }),
      withdrewClaimedCompact' = withdrewClaimedCompact,
    } else if (WITHDRAW_IGNORES_CLAIMED) all {
      compacts' = compacts.set(c, {
        ...compacts.get(c),
        status: "cancelled",
        controlPending: false,
      }),
      withdrewClaimedCompact' = true,
    } else all {
      compacts' = compacts,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    },
    msgs' = msgs,
    activeLeaf' = activeLeaf,
    lease' = lease,
    ask' = ask,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      notif' = notif,
      departedNotifAdopted' = departedNotifAdopted,
      askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 17. Switch to another version's latest descendant (POST /branch, design.md §4.4)
  // Records whole-command outcome under requestId `p` in thread_hand_backs.
  action branchSwitch(p: int, targetNode: int): bool = {
    val resolvedLeaf = subtreeLeaf(targetNode, msgs, compacts)
    val switching = resolvedLeaf != activeLeaf
    val toSuspend = if (switching) departToSuspend(lease, msgs) else Set()
    val toHandBack = if (switching) departToHandBack(lease, msgs) else Set()
    val cancelId = if (switching and lease.present) lease.execId else 0
    all {
      not(presses.get(p).recorded),
      nodeAlive(targetNode, msgs, compacts),
      presses' = presses.set(p, {
        recorded: true,
        kind: "branch_switch",
        handedBack: toHandBack,
        answered: Set(),
        gone: Set(),
        cancelledExecId: cancelId,
        branchTargetLeafId: resolvedLeaf,
      }),
      msgs' = MSGS.mapBy(m =>
        if (toSuspend.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          suspended: true,
        } else if (toHandBack.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          handedBackBy: p,
        } else {
          msgs.get(m)
        }
      ),
      handedBackCount' = MSGS.mapBy(m =>
        if (toHandBack.contains(m)) handedBackCount.get(m) + 1 else handedBackCount.get(m)
      ),
      suspendedCount' = MSGS.mapBy(m =>
        if (toSuspend.contains(m)) suspendedCount.get(m) + 1 else suspendedCount.get(m)
      ),
      compacts' = if (switching) cancelQueuedCompacts(compacts) else compacts,
      ask' = if (switching) cancelLiveAsk(ask) else ask,
      notif' = if (
        switching
          and not(NOTIF_IGNORES_BRANCH_DEPARTURE)
          and notif.status == "pending"
          and not(isOnLineage(resolvedLeaf, notif.callerNode, msgs, compacts))
      ) { ...notif, status: "retired" } else notif,
      lease' = if (switching and lease.present) {
        ...lease,
        receipt: lease.receipt.exclude(toSuspend).exclude(toHandBack),
        cancelRequested: true,
      } else {
        lease
      },
      committedCancels' = if (switching and lease.present) committedCancels.union(Set(lease.execId)) else committedCancels,
      activeLeaf' = resolvedLeaf,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      answeredCount' = answeredCount,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
      departedNotifAdopted' = departedNotifAdopted,
      askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 18. Replay a previously recorded POST /branch request (design.md §4.4)
  // Must return the recorded outcome without re-moving activeLeaf or cancelling a newer run.
  action replayBranchSwitch(p: int): bool = {
    val rec = presses.get(p)
    val wouldMutateLeaf = activeLeaf != rec.branchTargetLeafId
    val wouldCancelNewRun = lease.present and not(lease.cancelRequested)
    all {
      rec.recorded,
      rec.kind == "branch_switch",
      if (REPLAY_SWITCH_REAPPLIES) all {
        activeLeaf' = rec.branchTargetLeafId,
        lease' = if (lease.present) { ...lease, cancelRequested: true } else lease,
        replayedSwitchMutated' = (replayedSwitchMutated or wouldMutateLeaf or wouldCancelNewRun),
      } else all {
        activeLeaf' = activeLeaf,
        lease' = lease,
        replayedSwitchMutated' = replayedSwitchMutated,
      },
      msgs' = msgs,
      compacts' = compacts,
      ask' = ask,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 19. Lease heartbeat expires while holder is still alive
  action leaseExpire: bool = all {
    lease.present,
    not(lease.expired),
    lease' = { ...lease, expired: true },
    msgs' = msgs,
    compacts' = compacts,
    activeLeaf' = activeLeaf,
    ask' = ask,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 20. Live holder renews its lease heartbeat (drizzle-run-claim.ts: renew)
  action leaseRenew(s: int): bool = all {
    lease.present,
    lease.holder == s,
    not(lease.crashed),
    lease.expired,
    lease' = { ...lease, expired: false },
    msgs' = msgs,
    compacts' = compacts,
    activeLeaf' = activeLeaf,
    ask' = ask,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 21. Server holding the lease crashes: Postgres drops its advisory session lock
  action crash(s: int): bool = all {
    lease.present,
    lease.holder == s,
    not(lease.crashed),
    lease' = { ...lease, crashed: true, expired: true },
    sessionLockHolder' = 0,
    msgs' = msgs,
    compacts' = compacts,
    activeLeaf' = activeLeaf,
    ask' = ask,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
  }

  // 22. Repair stale execution after acquiring the free session lock
  // (execution-settlement.ts: settleStaleExecution -> retireOrphanedReply / clearOrphanedReceipt)
  // Ignores unclaimed queued compactions (status == "queued" && execId == 0).
  action repair: bool = {
    val retireReceipt =
      if (lease.hasBoundTurn and lease.holderKind == "assistant") lease.receipt else Set()
    all {
      sessionLockHolder == 0,
      lease.present,
      msgs' = MSGS.mapBy(m =>
        if (retireReceipt.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          deliveredByExec: lease.execId,
        } else {
          msgs.get(m)
        }
      ),
      answeredCount' = MSGS.mapBy(m =>
        if (retireReceipt.contains(m)) answeredCount.get(m) + 1 else answeredCount.get(m)
      ),
      compacts' = if (lease.hasBoundTurn and lease.holderKind == "compaction" and lease.boundCompactId != 0)
        compacts.set(lease.boundCompactId, { ...compacts.get(lease.boundCompactId), status: "cancelled" })
      else compacts,
      lease' = EMPTY_LEASE,
      sessionLockHolder' = 0,
      activeLeaf' = activeLeaf,
      ask' = if (not(PENDING_ASK_IGNORES_BRANCH_CANCEL) and ask.status == "pending" and ask.turnExecId == lease.execId) {
        ...ask,
        status: "cancelled",
        continuation: "none",
      } else ask,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      handedBackCount' = handedBackCount,
      suspendedCount' = suspendedCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      departedMsgAdopted' = departedMsgAdopted,
      askOpenedAfterCancel' = askOpenedAfterCancel,
      replayedSwitchMutated' = replayedSwitchMutated,
      withdrewClaimedCompact' = withdrewClaimedCompact,
    notif' = notif,
    departedNotifAdopted' = departedNotifAdopted,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    }
  }

  // 18b. Publish a background subagent report notification bound to its caller turn
  // (spawn/report-publisher.ts: publish under lockThreadAsRuntime).
  // Admitted into the inbox only when callerNode is on the active lineage.
  action publishChildNotif(callerNode: int): bool = all {
    notif.status == "none",
    nodeAlive(callerNode, msgs, compacts),
    isOnLineage(activeLeaf, callerNode, msgs, compacts),
    notif' = { status: "pending", callerNode: callerNode },
    msgs' = msgs,
    compacts' = compacts,
    activeLeaf' = activeLeaf,
    lease' = lease,
    ask' = ask,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    suspendedCount' = suspendedCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    departedMsgAdopted' = departedMsgAdopted,
    departedNotifAdopted' = departedNotifAdopted,
    askOpenedAfterCancel' = askOpenedAfterCancel,
    askCreatedAfterCancel' = askCreatedAfterCancel,
    replayedSwitchMutated' = replayedSwitchMutated,
    withdrewClaimedCompact' = withdrewClaimedCompact,
  }

  // ---- Combined step relation ----

  action step = any {
    nondet m = MSGS.oneOf()
    admit(m),

    nondet s = SERVERS.oneOf()
    any {
      wakeAndClaim(s),
      reserveAssistant(s),
      nondet c = COMPACTS.oneOf()
      reserveCompaction(s, c),
      nondet c = COMPACTS.oneOf()
      claimAnchoredCompaction(s, c),
      adoptAtBoundary(s),
      preDispatchCheck(s),
      dispatchModelCall(s),
      completeResponse(s),
      closeExecution(s),
      requestPendingAsk(s),
      finalizeAsk(s),
      cancelAndClose(s),
      compactionCommit(s),
      leaseRenew(s),
      crash(s),
    },

    nondet p = PRESSES.oneOf()
    nondet seenThrough = 0.to(MSGS.size() + COMPACTS.size()).oneOf()
    nondet seenExecId = 0.to(nextExecId).oneOf()
    pressStop(p, seenThrough, seenExecId),

    nondet p = PRESSES.oneOf()
    replayPress(p),

    nondet p = PRESSES.oneOf()
    nondet m = MSGS.oneOf()
    cancelQueue(p, m),

    nondet seenThrough = 0.to(MSGS.size() + COMPACTS.size()).oneOf()
    nondet seenExecId = 1.to(nextExecId).oneOf()
    nondet w = MSGS.oneOf()
    sendNow(seenThrough, seenExecId, w),

    nondet targetMsg = MSGS.oneOf()
    nondet newMsg = MSGS.oneOf()
    branchEdit(targetMsg, newMsg),

    nondet targetC = COMPACTS.oneOf()
    nondet newC = COMPACTS.oneOf()
    compactEdit(targetC, newC),

    nondet c = COMPACTS.oneOf()
    withdrawCompact(c),

    nondet p = PRESSES.oneOf()
    nondet targetNode = MSGS.union(COMPACTS).oneOf()
    branchSwitch(p, targetNode),

    nondet p = PRESSES.oneOf()
    replayBranchSwitch(p),

    nondet callerNode = MSGS.union(COMPACTS).oneOf()
    publishChildNotif(callerNode),

    resolveAskStructured,
    leaseExpire,
    cancelByTurn,
    repair,
  }

  // ---- Invariants ----

  // 1. Every admitted message is answered at most once, handed back at most once,
  // or suspended at most once, never more than one.
  val invMessageOnce: bool =
    MSGS.forall(m =>
      answeredCount.get(m) + handedBackCount.get(m) + suspendedCount.get(m) <= 1
        and (msgs.get(m).delivered implies (answeredCount.get(m) + handedBackCount.get(m) + suspendedCount.get(m) == 1))
    )

  // 2. At most one live holder at a time, and live holder matches session lock.
  val invSingleLiveHolder: bool =
    ((lease.present and not(lease.crashed)) implies sessionLockHolder == lease.holder)
      and (sessionLockHolder != 0 implies (lease.present and not(lease.crashed) and lease.holder == sessionLockHolder))

  // 3. Once a Stop/Cancel commits for an execution, its pre-dispatch check never passes again.
  // The call cannot be atomic with the check, so this is what the code can promise.
  val invNoDispatchCheckAfterCommittedStop: bool =
    not(checkPassedAfterCancel)

  // 4. A handed-back message is in no conversation read, never in a receipt, and never delivered by an execution.
  val invHandedBackExcluded: bool =
    MSGS.forall(m =>
      msgs.get(m).handedBackBy != 0 implies (
        not(inConversationRead(m, msgs))
          and not(lease.receipt.contains(m))
          and msgs.get(m).deliveredByExec == 0
      )
    )

  // 5. Stored press decisions are internally disjoint and match durable message outcomes.
  val invReplayConsistent: bool =
    PRESSES.forall(p => {
      val rec = presses.get(p)
      rec.recorded implies (
        rec.handedBack.intersect(rec.answered).size() == 0
          and rec.handedBack.intersect(rec.gone).size() == 0
          and rec.answered.intersect(rec.gone).size() == 0
          and rec.handedBack.forall(m => msgs.get(m).handedBackBy == p and msgs.get(m).delivered)
      )
    })

  // 6. No committed branch version (writer turn with siblings) is ever retracted.
  val invNoBranchVersionRetracted: bool =
    MSGS.forall(m =>
      msgs.get(m).isBranchVersion implies (
        msgs.get(m).handedBackBy == 0
          and inConversationRead(m, msgs)
      )
    )

  // 7. No queued message from a departed branch is ever adopted (delivered) on a new branch.
  val invNoDepartedMsgAdopted: bool =
    not(departedMsgAdopted)

  // 8. No ask is created or opened off the active lineage, no cancelled execution leaves a live ask
  // behind, and no pending ask outlives its execution.
  val invNoOffPathOpenAsk: bool =
    not(askOpenedAfterCancel)
      and not(askCreatedAfterCancel)
      and (ask.status == "pending" implies (
        isOnLineage(activeLeaf, ask.anchorNode, msgs, compacts)
          and lease.present
          and lease.execId == ask.turnExecId
      ))
      and (ask.status == "open" implies isOnLineage(activeLeaf, ask.anchorNode, msgs, compacts))
      and (ask.continuation == "pending" implies isOnLineage(activeLeaf, ask.anchorNode, msgs, compacts))

  // 8b. No branch-bound child notification from a departed branch stays pending or is adopted.
  val invNoDepartedNotifAdopted: bool =
    not(departedNotifAdopted)
      and (notif.status == "pending" implies isOnLineage(activeLeaf, notif.callerNode, msgs, compacts))

  // 9. A replayed branch switch never changes activeLeaf or cancels a run started after the original command.
  val invReplaySwitchNoSideEffects: bool =
    not(replayedSwitchMutated)

  // 10. Anchored compaction lifecycle: queued compactions stay unclaimed on the active lineage;
  // claimed compactions bind to the live/crashed lease and cannot be withdrawn.
  val invAnchoredCompactionLifecycle: bool =
    not(withdrewClaimedCompact)
      and COMPACTS.forall(c => {
        val cs = compacts.get(c)
        (cs.status == "queued" implies (
          cs.execId == 0
            and cs.controlPending
            and isOnLineage(activeLeaf, c, msgs, compacts)
        ))
          and (cs.status == "claimed" implies (
            cs.execId != 0
              and not(cs.controlPending)
              and lease.present
              and lease.boundCompactId == c
          ))
      })

  val allInvariants: bool = all {
    invMessageOnce,
    invSingleLiveHolder,
    invNoDispatchCheckAfterCommittedStop,
    invHandedBackExcluded,
    invReplayConsistent,
    invNoBranchVersionRetracted,
    invNoDepartedMsgAdopted,
    invNoOffPathOpenAsk,
    invNoDepartedNotifAdopted,
    invReplaySwitchNoSideEffects,
    invAnchoredCompactionLifecycle,
  }
}

// Fixed protocol: all guards enabled.
module run_lease_bounded {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    COMPACTS = Set(10, 11),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
    DEPART_RETRACTS_BRANCH_VERSION = false,
    DEPART_SKIPS_QUEUE_CLEANUP = false,
    ASK_IGNORES_BRANCH_CANCEL = false,
    PENDING_ASK_IGNORES_BRANCH_CANCEL = false,
    NOTIF_IGNORES_BRANCH_DEPARTURE = false,
    REPLAY_SWITCH_REAPPLIES = false,
    WITHDRAW_IGNORES_CLAIMED = false,
  ).*
}

// Mutant reproducing pre-5eff562835 p2315: pre-dispatch read() filters by expiresAt > now.
module run_lease_p2315_mutant {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    COMPACTS = Set(10, 11),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = true,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
    DEPART_RETRACTS_BRANCH_VERSION = false,
    DEPART_SKIPS_QUEUE_CLEANUP = false,
    ASK_IGNORES_BRANCH_CANCEL = false,
    PENDING_ASK_IGNORES_BRANCH_CANCEL = false,
    NOTIF_IGNORES_BRANCH_DEPARTURE = false,
    REPLAY_SWITCH_REAPPLIES = false,
    WITHDRAW_IGNORES_CLAIMED = false,
  ).*
}

// Mutant: drizzle-run-claim cancelExecution/requestCancel filter by expiresAt > now.
module run_lease_cancel_expiry_mutant {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    COMPACTS = Set(10, 11),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = true,
    DEPART_RETRACTS_BRANCH_VERSION = false,
    DEPART_SKIPS_QUEUE_CLEANUP = false,
    ASK_IGNORES_BRANCH_CANCEL = false,
    PENDING_ASK_IGNORES_BRANCH_CANCEL = false,
    NOTIF_IGNORES_BRANCH_DEPARTURE = false,
    REPLAY_SWITCH_REAPPLIES = false,
    WITHDRAW_IGNORES_CLAIMED = false,
  ).*
}

// Mutant: departure/Stop retracts pending committed branch versions instead of suspending them.
module run_lease_retract_branch_version_mutant {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    COMPACTS = Set(10, 11),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
    DEPART_RETRACTS_BRANCH_VERSION = true,
    DEPART_SKIPS_QUEUE_CLEANUP = false,
    ASK_IGNORES_BRANCH_CANCEL = false,
    PENDING_ASK_IGNORES_BRANCH_CANCEL = false,
    NOTIF_IGNORES_BRANCH_DEPARTURE = false,
    REPLAY_SWITCH_REAPPLIES = false,
    WITHDRAW_IGNORES_CLAIMED = false,
  ).*
}

// Mutant: departure skips handing back / suspending pending messages from the departed branch.
module run_lease_departed_msg_adopted_mutant {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    COMPACTS = Set(10, 11),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
    DEPART_RETRACTS_BRANCH_VERSION = false,
    DEPART_SKIPS_QUEUE_CLEANUP = true,
    ASK_IGNORES_BRANCH_CANCEL = false,
    PENDING_ASK_IGNORES_BRANCH_CANCEL = false,
    NOTIF_IGNORES_BRANCH_DEPARTURE = false,
    REPLAY_SWITCH_REAPPLIES = false,
    WITHDRAW_IGNORES_CLAIMED = false,
  ).*
}

// Mutant: finalizer opens an ask without checking !cancelRequested && onActiveLineage.
// Uses a smaller state space (2 messages, 1 compaction, 1 press) so random simulation
// reliably reaches the 4-step requestPendingAsk -> cancel -> finalizeAsk path.
module run_lease_off_path_ask_mutant {
  import run_lease(
    SERVERS = Set(1),
    MSGS = Set(1, 2),
    COMPACTS = Set(10),
    PRESSES = Set(1),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
    DEPART_RETRACTS_BRANCH_VERSION = false,
    DEPART_SKIPS_QUEUE_CLEANUP = false,
    ASK_IGNORES_BRANCH_CANCEL = true,
    PENDING_ASK_IGNORES_BRANCH_CANCEL = false,
    NOTIF_IGNORES_BRANCH_DEPARTURE = false,
    REPLAY_SWITCH_REAPPLIES = false,
    WITHDRAW_IGNORES_CLAIMED = false,
  ).*
}

// Mutant: replaying POST /branch re-applies the switch instead of returning the recorded outcome.
module run_lease_replay_switch_mutant {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    COMPACTS = Set(10, 11),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
    DEPART_RETRACTS_BRANCH_VERSION = false,
    DEPART_SKIPS_QUEUE_CLEANUP = false,
    ASK_IGNORES_BRANCH_CANCEL = false,
    PENDING_ASK_IGNORES_BRANCH_CANCEL = false,
    NOTIF_IGNORES_BRANCH_DEPARTURE = false,
    REPLAY_SWITCH_REAPPLIES = true,
    WITHDRAW_IGNORES_CLAIMED = false,
  ).*
}

// Mutant: withdrawing a /compact control ignores executionId != null and cancels a claimed compaction.
module run_lease_withdraw_claimed_compact_mutant {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    COMPACTS = Set(10, 11),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
    DEPART_RETRACTS_BRANCH_VERSION = false,
    DEPART_SKIPS_QUEUE_CLEANUP = false,
    ASK_IGNORES_BRANCH_CANCEL = false,
    PENDING_ASK_IGNORES_BRANCH_CANCEL = false,
    NOTIF_IGNORES_BRANCH_DEPARTURE = false,
    REPLAY_SWITCH_REAPPLIES = false,
    WITHDRAW_IGNORES_CLAIMED = true,
  ).*
}


// Mutant: pending ask creation ignores owned-lease cancellation and active lineage, and finalizer
// skips cancelling pending asks on already-terminal turns.
module run_lease_pending_ask_after_cancel_mutant {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    COMPACTS = Set(10, 11),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
    DEPART_RETRACTS_BRANCH_VERSION = false,
    DEPART_SKIPS_QUEUE_CLEANUP = false,
    ASK_IGNORES_BRANCH_CANCEL = false,
    PENDING_ASK_IGNORES_BRANCH_CANCEL = true,
    NOTIF_IGNORES_BRANCH_DEPARTURE = false,
    REPLAY_SWITCH_REAPPLIES = false,
    WITHDRAW_IGNORES_CLAIMED = false,
  ).*
}

// Mutant: queued child report notification is not retired on departure or filtered on adoption.
module run_lease_departed_notif_adopted_mutant {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    COMPACTS = Set(10, 11),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
    DEPART_RETRACTS_BRANCH_VERSION = false,
    DEPART_SKIPS_QUEUE_CLEANUP = false,
    ASK_IGNORES_BRANCH_CANCEL = false,
    PENDING_ASK_IGNORES_BRANCH_CANCEL = false,
    NOTIF_IGNORES_BRANCH_DEPARTURE = true,
    REPLAY_SWITCH_REAPPLIES = false,
    WITHDRAW_IGNORES_CLAIMED = false,
  ).*
}
