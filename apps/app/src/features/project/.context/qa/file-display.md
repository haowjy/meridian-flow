# Files outside the browser's image support

Generate an uncompressed 800×600 TIFF with sharp so its image directory lies beyond the first 64 KiB. Also seed its first 200 bytes as a broken TIFF, a HEVC HEIC, an unknown-suffix binary (not UTF-8 text), and a DOCX with embedded TIFF.

Check imported files, pasted figures and chat attachments against the same bytes: good TIFF/HEIC get a WebP preview, undecodable files a Download card rather than Retry or a broken image. In `./mf thread context <thread> --view raw --json` the good TIFF has MIME type `image/webp`<!-- context-ref: ignore -->; broken TIFF is text only. On a fresh stack check `./mf log`: `worker_unavailable` means a worker packaging error, not a bad image. Follow failed conversion with a good HEIC to catch a wedged worker.
