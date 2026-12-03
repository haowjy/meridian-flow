# domains/export — mechanism

Entry rules: [AGENTS.md](../AGENTS.md).

## Download

One session-authenticated GET `/api/projects/:id/export.zip` with
`scratch=0|1&uploads=0|1`. Every request rechecks document and Work file policy,
filters chat-owned Scratch and ahead-link source names by chat visibility, freezes the paths, and streams. There is no ticket, prepared state or process
lifetime dependency. The archive mirrors Space folders at its root, excluding
`.agents/` and `.meridian/`. Links to included files and folders are relative disk
paths. The v2 marker identifies a separate optional Works export and reports the
number of link occurrences excluded during streaming.

ZIP output is incremental, with browser and network backpressure, so even a large
file costs a chunk, not its size. A stored file is opened before its zip entry is
added. One the store reports `not_found` is left out and named in
`Missing files.txt` at the zip's root; any other failure cuts the connection.
Project export and published video bundles share `streamZipEntries` and
portable sibling naming. fflate has no ZIP64, so `download` refuses (413) near
4 GiB or above the entry count limit.

## Preview

GET `/api/projects/:id/export/preview` returns advisory current-state outside-link
and pending-document counts (documents with draft changes waiting for review). It
runs the same `ExportLinkScope` pass the ZIP uses over current collab content rather than `document_links`: those rows are a lagging
certified-cut hint, omit ref-less internal hrefs, and would need a second
outside-link classifier (settlements, ahead paths, contextual hrefs) that could
drift from the export. The request's abort signal stops the pass between
documents, so a superseded or closed-dialog preview stops reading. Preview and
download can differ when content changes. The browser owns download progress and
failure; preview errors belong in the dialog and do not prevent Export.
