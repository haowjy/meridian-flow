// Formal specification of Flow's run lease, Stop, queued-message hand-back,
// compaction, crash, lease expiry, and repair protocol ("job under a lease").
//
// Each action is one step the server takes: a committed database transaction, or the
// paid model call itself (never merging two code steps into one), matching:
//   - apps/server/server/domains/runtime/adapters/drizzle-run-claim.ts
//   - apps/server/server/domains/runtime/adapters/drizzle-hand-backs.ts
//   - apps/server/server/domains/runtime/loop/stop-rule.ts
//   - apps/server/server/domains/runtime/loop/delivery/thread-commands.ts
//   - apps/server/server/domains/runtime/loop/delivery/delivery-service.ts
//   - apps/server/server/domains/runtime/loop/delivery/execution-settlement.ts
//   - apps/server/server/domains/runtime/loop/execute-loop.ts
//   - apps/server/server/domains/runtime/loop/compaction-phase.ts
//   - apps/server/server/domains/runtime/model-call.ts

module run_lease {
  const SERVERS: Set[int]
  const MSGS: Set[int]
  const PRESSES: Set[int]
  const DISPATCH_USES_EXPIRY_FILTERED_READ: bool
  const CANCEL_BY_TURN_FILTERS_EXPIRY: bool

  type MsgState = {
    admitted: bool,
    seq: int,
    delivered: bool,
    deliveredByExec: int,
    deliveredToFailed: bool,
    handedBackBy: int,
  }

  type LeaseState = {
    present: bool,
    execId: int,
    holder: int,
    holderKind: str, // "none" | "assistant" | "compaction"
    receipt: Set[int],
    expired: bool,
    cancelRequested: bool,
    hasBoundTurn: bool,
    dispatched: bool,
    crashed: bool,
    checked: bool, // beforeDispatch passed; the gateway call has not started yet
  }

  type PressRecord = {
    recorded: bool,
    handedBack: Set[int],
    answered: Set[int],
    gone: Set[int],
    cancelledExecId: int,
  }

  var msgs: int -> MsgState
  var lease: LeaseState
  var sessionLockHolder: int
  var nextSeq: int
  var nextExecId: int
  var presses: int -> PressRecord
  var answeredCount: int -> int
  var handedBackCount: int -> int
  var committedCancels: Set[int]
  var checkPassedAfterCancel: bool
  var failedAttemptExecId: int

  pure val EMPTY_LEASE: LeaseState = {
    present: false,
    execId: 0,
    holder: 0,
    holderKind: "none",
    receipt: Set(),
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
    delivered: false,
    deliveredByExec: 0,
    deliveredToFailed: false,
    handedBackBy: 0,
  }

  pure val EMPTY_PRESS: PressRecord = {
    recorded: false,
    handedBack: Set(),
    answered: Set(),
    gone: Set(),
    cancelledExecId: 0,
  }

  // ---- Pure helpers mirroring stop-rule.ts ----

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

  // ---- Initialization ----

  action init = all {
    msgs' = MSGS.mapBy(_ => EMPTY_MSG),
    lease' = EMPTY_LEASE,
    sessionLockHolder' = 0,
    nextSeq' = 1,
    nextExecId' = 1,
    presses' = PRESSES.mapBy(_ => EMPTY_PRESS),
    answeredCount' = MSGS.mapBy(_ => 0),
    handedBackCount' = MSGS.mapBy(_ => 0),
    committedCancels' = Set(),
    checkPassedAfterCancel' = false,
    failedAttemptExecId' = 0,
  }

  // ---- Actions (one per DB transaction) ----

  // 1. Admit a writer message into the inbox (user-turn-admission.ts / drizzle-inbox.ts)
  action admit(m: int): bool = all {
    not(msgs.get(m).admitted),
    msgs' = msgs.set(m, {
      admitted: true,
      seq: nextSeq,
      delivered: false,
      deliveredByExec: 0,
      deliveredToFailed: false,
      handedBackBy: 0,
    }),
    nextSeq' = nextSeq + 1,
    lease' = lease,
    sessionLockHolder' = sessionLockHolder,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    // Admitting a writer message forgets the failed attempt and advances activeLeafTurnId.
    failedAttemptExecId' = 0,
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
      expired: false,
      cancelRequested: false,
      hasBoundTurn: false,
      dispatched: false,
      crashed: false,
      checked: false,
    },
    nextExecId' = nextExecId + 1,
    msgs' = msgs,
    nextSeq' = nextSeq,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    failedAttemptExecId' = failedAttemptExecId,
  }

  // 3. Reserve initial assistant turn and bind adopted messages
  // (delivery-service.ts: startBoundary -> commitReservation -> bindTurn)
  action reserveAssistant(s: int): bool = {
    val batch = pendingMsgs(msgs)
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      not(lease.hasBoundTurn),
      not(lease.cancelRequested),
      batch.size() > 0,
      lease' = {
        ...lease,
        holderKind: "assistant",
        hasBoundTurn: true,
        receipt: batch,
        dispatched: false,
      },
      msgs' = msgs,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = 0,
    }
  }

  // 4. Reserve start-time compaction placeholder (may carry waiting messages in receipt)
  // (delivery-service.ts: startBoundary -> commitReservation for compaction)
  action reserveCompaction(s: int): bool = {
    val batch = pendingMsgs(msgs)
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      not(lease.hasBoundTurn),
      not(lease.cancelRequested),
      lease' = {
        ...lease,
        holderKind: "compaction",
        hasBoundTurn: true,
        receipt: batch,
        dispatched: false,
      },
      msgs' = msgs,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = 0,
    }
  }

  // 5. Adopt waiting messages at a boundary into a successor assistant turn
  // (delivery-service.ts: continueBoundary -> commitAdoption)
  action adoptAtBoundary(s: int): bool = {
    val newlyAdopted = unadoptedPending(lease, msgs)
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      lease.hasBoundTurn,
      lease.holderKind == "assistant",
      not(lease.cancelRequested),
      newlyAdopted.size() > 0,
      lease' = {
        ...lease,
        receipt: lease.receipt.union(newlyAdopted),
        dispatched: false,
      },
      msgs' = msgs,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = failedAttemptExecId,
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
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    committedCancels' = committedCancels,
    failedAttemptExecId' = failedAttemptExecId,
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
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    failedAttemptExecId' = failedAttemptExecId,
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
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      handedBackCount' = handedBackCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = failedAttemptExecId,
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
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    failedAttemptExecId' = failedAttemptExecId,
  }

  // 7c. Model call fails before producing any output; settle as error and record retractable failed attempt
  // (execution-settlement.ts: settleTerminal + acknowledgeFailedReply)
  action failAndClose(s: int, providerDeclined: bool): bool = {
    val ackReceipt = lease.receipt
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      lease.hasBoundTurn,
      lease.holderKind == "assistant",
      lease.dispatched,
      not(lease.cancelRequested),
      ackReceipt.size() > 0,
      msgs' = MSGS.mapBy(m =>
        if (ackReceipt.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          deliveredByExec: lease.execId,
          deliveredToFailed: true,
        } else {
          msgs.get(m)
        }
      ),
      lease' = EMPTY_LEASE,
      sessionLockHolder' = 0,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = if (providerDeclined) lease.execId else 0,
    }
  }

  // 8. Cancel and close when cancelRequested is observed by the live holder
  // (execute-loop.ts: cancelExit -> execution-settlement.ts: settleTerminal + acknowledgeFailedReply)
  action cancelAndClose(s: int): bool = {
    val ackReceipt = if (lease.holderKind == "assistant") lease.receipt else Set()
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      lease.hasBoundTurn,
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
      lease' = EMPTY_LEASE,
      sessionLockHolder' = 0,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      handedBackCount' = handedBackCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = failedAttemptExecId,
    }
  }

  // 9. Compaction completes and either transitions to successor assistant turn or ends
  // (compaction-phase.ts + delivery-service.ts: commitAdoption for placeholder)
  action compactionCommit(s: int): bool = {
    val nextBatch = lease.receipt.union(unadoptedPending(lease, msgs))
    all {
      lease.present,
      lease.holder == s,
      not(lease.crashed),
      lease.hasBoundTurn,
      lease.holderKind == "compaction",
      not(lease.cancelRequested),
      if (nextBatch.size() > 0) all {
        lease' = {
          ...lease,
          holderKind: "assistant",
          receipt: nextBatch,
          dispatched: false,
        },
        sessionLockHolder' = sessionLockHolder,
      } else all {
        lease' = EMPTY_LEASE,
        sessionLockHolder' = 0,
      },
      msgs' = msgs,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = failedAttemptExecId,
    }
  }

  // 10. Press Stop (local or remote): thread-commands.ts stop -> stop-rule.ts decideStop
  action pressStop(p: int, seenThrough: int, seenExecId: int): bool = {
    val covered = MSGS.filter(m => msgs.get(m).admitted and msgs.get(m).seq <= seenThrough)
    val later = MSGS.filter(m => msgs.get(m).admitted and not(covered.contains(m)))
    val carried = isCarried(lease)
    val cancels =
      carried
        and (lease.execId == seenExecId or covered.exists(m => takesOn(lease, m, msgs)))
        and not(later.exists(m => takesOn(lease, m, msgs)))
    val gone = covered.filter(m => msgs.get(m).handedBackBy != 0)
    val handBack = covered.filter(m =>
      msgs.get(m).handedBackBy == 0
        and not(msgs.get(m).delivered)
        and (
          not(lease.receipt.contains(m))
          or (cancels and lease.holderKind == "compaction")
        )
    )
    val answered = covered.exclude(gone).exclude(handBack)
    val cancelId = if (cancels) lease.execId else 0
    all {
      not(presses.get(p).recorded),
      presses' = presses.set(p, {
        recorded: true,
        handedBack: handBack,
        answered: answered,
        gone: gone,
        cancelledExecId: cancelId,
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
      lease' = if (lease.present) {
        ...lease,
        receipt: lease.receipt.exclude(handBack),
        cancelRequested: lease.cancelRequested or cancels,
      } else {
        lease
      },
      committedCancels' = if (cancels) committedCancels.union(Set(lease.execId)) else committedCancels,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      answeredCount' = answeredCount,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = failedAttemptExecId,
    }
  }

  // 11. Replay a previously recorded Stop/CancelQueue request (idempotent)
  action replayPress(p: int): bool = all {
    presses.get(p).recorded,
    msgs' = msgs,
    lease' = lease,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    failedAttemptExecId' = failedAttemptExecId,
  }

  // 12. Hand back queued IDs, or the complete receipt of the seen provider decline.
  // (thread-commands.ts: handBack -> stop-rule.ts: decideHandBack / forget-failed-attempt.ts: decideFailedAttemptRetraction)
  action handBack(p: int, queueTarget: int, seenFailedExec: int): bool = {
    val editing = seenFailedExec != 0
    val canRetractFailed = editing and seenFailedExec == failedAttemptExecId
      and not(lease.present) and pendingMsgs(msgs).size() == 0
    val covered =
      if (editing) {
        if (canRetractFailed) MSGS.filter(m =>
          msgs.get(m).delivered and msgs.get(m).deliveredByExec == seenFailedExec)
        else Set()
      } else if (msgs.get(queueTarget).admitted) Set(queueTarget)
      else Set()
    val gone = covered.filter(m => msgs.get(m).handedBackBy != 0)
    val handBack = covered.filter(m =>
      msgs.get(m).handedBackBy == 0
        and (editing or (not(msgs.get(m).delivered) and not(lease.receipt.contains(m)))))
    val retractedFailed = editing and handBack.size() > 0
    val answered = covered.exclude(gone).exclude(handBack)
    all {
      not(presses.get(p).recorded),
      presses' = presses.set(p, {
        recorded: true,
        handedBack: handBack,
        answered: answered,
        gone: gone,
        cancelledExecId: 0,
      }),
      msgs' = MSGS.mapBy(m =>
        if (handBack.contains(m)) {
          ...msgs.get(m),
          delivered: true,
          deliveredByExec: 0,
          deliveredToFailed: false,
          handedBackBy: p,
        } else {
          msgs.get(m)
        }
      ),
      handedBackCount' = MSGS.mapBy(m =>
        if (handBack.contains(m)) handedBackCount.get(m) + 1 else handedBackCount.get(m)
      ),
      lease' = lease,
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      answeredCount' = answeredCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = if (retractedFailed) 0 else failedAttemptExecId,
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
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = failedAttemptExecId,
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
      sessionLockHolder' = sessionLockHolder,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      answeredCount' = answeredCount,
      handedBackCount' = handedBackCount,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = failedAttemptExecId,
    }
  }

  // 14. Lease heartbeat expires while holder is still alive
  action leaseExpire: bool = all {
    lease.present,
    not(lease.expired),
    lease' = { ...lease, expired: true },
    msgs' = msgs,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    failedAttemptExecId' = failedAttemptExecId,
  }

  // 15. Live holder renews its lease heartbeat (drizzle-run-claim.ts: renew)
  action leaseRenew(s: int): bool = all {
    lease.present,
    lease.holder == s,
    not(lease.crashed),
    lease.expired,
    lease' = { ...lease, expired: false },
    msgs' = msgs,
    sessionLockHolder' = sessionLockHolder,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    failedAttemptExecId' = failedAttemptExecId,
  }

  // 16. Server holding the lease crashes: Postgres drops its advisory session lock
  action crash(s: int): bool = all {
    lease.present,
    lease.holder == s,
    not(lease.crashed),
    lease' = { ...lease, crashed: true, expired: true },
    sessionLockHolder' = 0,
    msgs' = msgs,
    nextSeq' = nextSeq,
    nextExecId' = nextExecId,
    presses' = presses,
    answeredCount' = answeredCount,
    handedBackCount' = handedBackCount,
    committedCancels' = committedCancels,
    checkPassedAfterCancel' = checkPassedAfterCancel,
    failedAttemptExecId' = failedAttemptExecId,
  }

  // 17. Repair stale execution after acquiring the free session lock
  // (execution-settlement.ts: settleStaleExecution -> retireOrphanedReply / clearOrphanedReceipt)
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
      lease' = EMPTY_LEASE,
      sessionLockHolder' = 0,
      nextSeq' = nextSeq,
      nextExecId' = nextExecId,
      presses' = presses,
      handedBackCount' = handedBackCount,
      committedCancels' = committedCancels,
      checkPassedAfterCancel' = checkPassedAfterCancel,
      failedAttemptExecId' = failedAttemptExecId,
    }
  }

  // ---- Combined step relation ----

  action step = any {
    nondet m = MSGS.oneOf()
    admit(m),

    nondet s = SERVERS.oneOf()
    any {
      wakeAndClaim(s),
      reserveAssistant(s),
      reserveCompaction(s),
      adoptAtBoundary(s),
      preDispatchCheck(s),
      dispatchModelCall(s),
      completeResponse(s),
      closeExecution(s),
      failAndClose(s, true),
      failAndClose(s, false),
      cancelAndClose(s),
      compactionCommit(s),
      leaseRenew(s),
      crash(s),
    },

    nondet p = PRESSES.oneOf()
    nondet seenThrough = 0.to(MSGS.size()).oneOf()
    nondet seenExecId = 0.to(nextExecId).oneOf()
    pressStop(p, seenThrough, seenExecId),

    nondet p = PRESSES.oneOf()
    replayPress(p),

    nondet p = PRESSES.oneOf()
    nondet m = MSGS.oneOf()
    handBack(p, m, 0),

    nondet p = PRESSES.oneOf()
    nondet seenFailedExec = 1.to(nextExecId).oneOf()
    handBack(p, 0, seenFailedExec),

    nondet seenThrough = 0.to(MSGS.size()).oneOf()
    nondet seenExecId = 1.to(nextExecId).oneOf()
    nondet w = MSGS.oneOf()
    sendNow(seenThrough, seenExecId, w),

    leaseExpire,
    cancelByTurn,
    repair,
  }

  // ---- Invariants ----

  // 1. Every admitted message is answered at most once or handed back at most once, never both.
  val invMessageOnce: bool =
    MSGS.forall(m =>
      answeredCount.get(m) + handedBackCount.get(m) <= 1
        and (
          msgs.get(m).delivered implies (
            answeredCount.get(m) + handedBackCount.get(m) == 1
              or msgs.get(m).deliveredToFailed
          )
        )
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

  val allInvariants: bool = all {
    invMessageOnce,
    invSingleLiveHolder,
    invNoDispatchCheckAfterCommittedStop,
    invHandedBackExcluded,
    invReplayConsistent,
  }
}

// Fixed protocol: readOwned before dispatch, and cancelExecution/requestCancel do not filter by expiresAt.
module run_lease_bounded {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
  ).*
}

// Mutant reproducing pre-5eff562835 p2315: pre-dispatch read() filters by expiresAt > now.
module run_lease_p2315_mutant {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = true,
    CANCEL_BY_TURN_FILTERS_EXPIRY = false,
  ).*
}

// Mutant: drizzle-run-claim cancelExecution/requestCancel filter by expiresAt > now.
module run_lease_main_bug {
  import run_lease(
    SERVERS = Set(1, 2),
    MSGS = Set(1, 2, 3),
    PRESSES = Set(1, 2),
    DISPATCH_USES_EXPIRY_FILTERED_READ = false,
    CANCEL_BY_TURN_FILTERS_EXPIRY = true,
  ).*
}
