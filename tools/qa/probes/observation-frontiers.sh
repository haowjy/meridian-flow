#!/usr/bin/env bash
set -euo pipefail

exec python3 - "${1:-}" <<'PY'
import sys, subprocess

filter_arg = sys.argv[1]


def sql_literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


where = ""
if filter_arg == "tree" or filter_arg.startswith(("live:", "fork:", "tree:")):
    where = f" WHERE of.room_key LIKE {sql_literal(filter_arg + '%')}"
elif filter_arg:
    where = f" WHERE of.thread_id = {sql_literal(filter_arg)}::uuid"

sql = f"""
SELECT
  of.recorded_seq,
  of.source_block_id,
  of.room_key,
  length(of.snapshot) AS frontier_bytes,
  left(encode(of.snapshot, 'hex'), 48) AS frontier_head,
  tb.turn_id,
  of.thread_id,
  left(coalesce(tb.content->>'output', ''), 80) AS output_head
FROM observation_frontiers of
LEFT JOIN turn_blocks tb ON tb.id = of.source_block_id
{where}
ORDER BY of.recorded_seq;
"""

subprocess.run(
    ["tools/dev/psql", "-v", "ON_ERROR_STOP=1", "-c", sql],
    check=True,
)
PY
