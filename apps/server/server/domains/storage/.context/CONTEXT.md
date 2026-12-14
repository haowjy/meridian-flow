# Object storage

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [storage boundary](../ports/object-store.ts)
- [object keys](../object-key.ts)
- [release](../object-release.ts)
- [derived objects](../derived-object.ts)
- [S3 adapter](../adapters/s3/s3-object-store.ts)

Persist `object://meridian/<key>` through the canonical helpers, never signed
URLs. Keep object providers behind the port; composition owns provider choice,
and dev tooling owns bucket isolation.

## Contract

A signed PUT is reusable and can replace its object, so don't persist a
reference to its destination. Uploads PUT to a temporary key under `incoming/`
(covered by a 2-day R2 bucket lifecycle expiry rule on staging and production)
and copy to an immutable key; never persist a key under `incoming/`. Use bounded reads for whole objects; if the import size limit
grows, cap or stream the organizer's reads too. ZIP downloads stream.

Local PUT and copy publish bytes and metadata by a single rename. Don't
separate them: a crash would leave half an object. Use a trailing slash to
list a subtree, since the port matches literal prefixes. S3 refuses an empty
range read, so a zero-byte object's head doesn't ask for one.

Node's local body deadline applies to signed local PUTs too. Nitro dev listens
in its main thread, so dev preloads its timeout there; a deployed local
provider keeps Node's limit. Use S3 or R2 for slow uplinks in production.

## Previews

Keep originals untouched. An image that the browser can draw still uses the
original in the editor; the model can use the preview to meet media limits.
All intake paths use `saveImagePreview`; a copy reuses the stored preview.
No preview, including after decoder failure, is a file card where the
original can't render.

Run preview conversion in the shared child-process pool (`file-intake/process-pool.ts`):
libheif's synchronous WASM would block the server, and a child process can be stopped
with `SIGKILL` on timeout or when the parent's resident-memory watchdog catches a runaway
job. Replace a child after a failed HEIC decode, OOM, or high-RSS job because its WASM
instance or heap may be unusable or stay bloated. Cap preview jobs from one import
so it can't starve other writers. Use the shared Nitro worker-entry plugin; its output
must include the worker and decoder dependencies in dev and prod.

## Chat media

A chat owns its copies independently of the source document. Release the
thread prefix after Work purge commits; document release doesn't touch it.

## Derived files

Add a derivative to `derivedObjectKeys`, the shared list used for release,
binary copy and import sweep. Delete the original first through
`ObjectRelease`; a concurrent converter checks after its put and removes the
derivative if the original vanished. Include compensating deletes in this rule.

Extract EPUB/PDF text on demand and cache it beside the original. This relies
on immutable original keys, including for sandbox mounts. Concurrent first
reads write the same bytes and rely on atomic PUT. Use the shared child-process
pool for new conversion jobs so file-controlled work has a time and memory bound
(enforced by the parent-side resident-memory watchdog; a memory-limit death maps to
`too_large`).
Check declared archive sizes before inflating and don't process XML entities.
Never put extracted content or raw decoder errors in logs or events.
