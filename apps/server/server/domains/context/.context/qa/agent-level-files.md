# Agent level files

Run `pnpm dev:infra` and then `pnpm test:probes agent-level-files`. The
[script](../../../../../../../tools/qa/probes/agent-level-files/run.mts)
composes the real server over a disposable database. There is no import route
in this slice; the script calls `AgentLevelFiles` as the route will. It calls
the real Save and Undo code and makes no model calls.

The probe runs these cases at both the account and project levels:

1. Create 160 source documents under one new folder in one call. Read back
   every file. The account case starts before Home has been opened.
2. Replace 20 documents in place. A request with identical base and target
   answers `unchanged`. Delete five untouched documents and confirm their
   identities are in Trash; an edited sixth document stays live.
3. Create over a document and merge into a missing path: both are `kept`.
   A folder, prose document, stored file and blocked ancestor are all
   `skipped`. Contents and occupants stay where they were.
4. Prepare two creates for the same paths before either applies. The first
   creates the documents and the second keeps them, with no twins. A partly
   overlapping batch creates only its remaining file. If an unbound path
   becomes vacant after preparation, it stays vacant.
5. Save a package twice with two changed files, delete one, then Undo the
   second Save. The surviving file reverts; the deleted one stays gone.

In the project case, a draft-only document occupies a requested path. The
create and delete affect the live tree, and the draft's document stays.

The script also times one cold-text and seven warm reads of a level with
164 source files across 164 skill folders. It checks that every file was
returned at each sample; the timing is not a pass threshold.

When the import screen is wired, confirm in the browser that the imported
files appear in the live tree without opening a Work or Home first, and that
its next open in a Work leaves the Work's draft files alone.
