# Room history compaction with lowered bounds

Run `pnpm dev:infra`, then `pnpm test:probes history-compaction`. The [probe](../../../../../../../../tools/qa/probes/history-compaction/run.mts) uses a scratch database, a small room and a 600 ms mark. Watch for changed text or `content_seq` after rows shrink, a fork that can no longer Apply its old change, or acceptance of a stale tab below cutoff.
