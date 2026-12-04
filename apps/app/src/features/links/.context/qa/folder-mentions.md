# Folder mention identity without a loaded tree

Seed Scratch in a different Work via `./mf doc put ".meridian/scratch/Remote Folder/Seed.md" --work "$work_handle" --text Seed`. Open a chat holding a mention to that folder without opening its Work's tree first. Follow and then delete the folder from another tab: the chip must resolve without a loaded catalog and turn dashed after removal. Inspect model context: a folder chip must not inline a document read.

Bind a Markdown link to a folder in a fresh holder before renaming the folder; `./mf doc read` must render the new path. Resolve a `../Renamed/`<!-- context-ref: ignore --> self-folder link from one child, then send 129 distinct missing folder identities in one resolve request: expect 129 gone answers, not a failed availability batch.
