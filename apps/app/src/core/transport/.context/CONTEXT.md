# Client transport seams

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## The document room on `loro-protocol`

The cookie can change accounts during a tab's lifetime. Join auth names the
tab's account separately so the next Join cannot inherit another account's
authority.

First sync means the copy was **handed** the Join's version, not that Join was
accepted or that the version was imported. The first distinction avoids an
empty page before a large chapter arrives; the second avoids waiting forever
when the composition guard is holding bytes. Reconnect transfers must not flash
as fresh AI writing. A tree-list Join can replace the copy under the transport;
take its version again before sending.

Client batches are acked; server batches are not, and a refused batch doesn't
count as received. A dropped connection forgets inflight frames: the next Join reads the new server
version, so an ack lost after import doesn't require retransmitting the imported
batch.

## Received and saved

The server can ack a batch well before the save. A crash between them loses that
batch from memory. The typing UI and a press wait for received; decisions that
release or delete a copy must read saved. A saved frame also proves receipt but
an ack cannot prove saved. Each Join resets saved evidence; a missing frame or
omitted doc key proves nothing. Sign-out and teardown waits must wake on a saved
frame even when no further text arrives.

Flow's control frames (room versions and saved versions) travel under one unused CRDT tag
(`LORO_CONTROL_CRDT`) with a 1-byte kind prefix through the update frame path and fragment like
ordinary batches. Reassemble before dispatch and dispatch by CRDT tag, or the copy will try to
import a control frame as document data. Leave `JoinRequest.version` and `JoinResponseOk.version`
empty so large documents never hit `loro-protocol`'s 256 KiB single-message cap. `DocumentSession`
marks a save overdue when edits authored in this tab were acknowledged more than
`ROOM_SAVE_MAX_WAIT_MS` plus a margin ago and are still not covered by a saved frame.

## Acknowledgement

Apply, Discard and Copy capture the room versions they need at the click and
keep them in the journal, not the request; a delivering tab can meet them
through an open session or a stored copy, and holds a fork's Live dependency
while waiting. Losing a room isn't delivery. A folder Copy must cover the whole project's unsent work because
membership is read at commit.

## Errors

Protocol auth failures encode reasons in the message, not appCode. Unknown
documents may be waiting for a create; retry rather than throwing away the copy.
An account mismatch ends the old account's lifetime. Access-change rejoin shows
read-only immediately and waits for the new Join's scope and read-only
reason. Server-error rejoins and repeated rejoins back off with `RETRY_MS`
instead of reconnecting in a tight loop. Expired sign-in stays visible across
retry closes until a Join answers.

## Access scope

Remember the last named permission across drops: a read-only room remains
read-only offline. An unnamed room is initially writable. A named scope can
disagree with the host's older Works catalog and must prompt a refresh rather
than make an old host decision permanent.

## Liveness

A half-open socket won't resend batches until it rejoins. The server's text
ping is outside the Loro protocol; count frames to detect silence in both
socket families. Connectivity hints go through the shared port and cooldown
so repeated wakes against a down server don't start a retry loop. Dev wire taps
log metadata only, never update contents.

See [connection states](state-machines.md) and the
[shared thread client](../../../../../../packages/thread-client/.context/CONTEXT.md).
