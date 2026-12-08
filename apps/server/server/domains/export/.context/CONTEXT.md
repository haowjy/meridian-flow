# Project export contracts

See [AGENTS.md](../AGENTS.md) for archive naming and snapshot rules.

Open a stored file before adding its ZIP entry. A missing object is listed in
`Missing files.txt`; another storage failure interrupts the download. Keep
the ZIP size and entry limits: fflate has no ZIP64.

## Preview

The preview is advisory. Use the same link pass as the archive; the
`document_links` projection can lag and omits ref-less links. A separate
classifier could disagree about settlements, ahead paths and relative links.
Stop reading between documents when the dialog cancels. A preview failure
doesn't prevent export.
