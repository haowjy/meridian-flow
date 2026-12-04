# Cross-origin file upload

With a disposable S3 endpoint configured, run `pnpm test:probes direct-put -- --serve 5190` and open the printed URL in a browser. Its 5 MiB upload must report HTTP 200 and at least one progress event. A local pass doesn't attest the hosted bucket.
