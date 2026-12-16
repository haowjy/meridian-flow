-- Before deploying the Live-only Space .mars/ rule, run on the old database.
-- Any results need review in the old build before deploy; this query changes nothing.
\set ON_ERROR_STOP on
BEGIN READ ONLY;

WITH RECURSIVE pending AS (
  -- Keep the tree and text tests aligned with the Changes view (tree/pending-documents.ts).
  SELECT b.draft_id, b.id, b.list_id
  FROM draft_tree_nodes b
  LEFT JOIN tree_nodes t ON t.id = b.id
  WHERE b.kind IN ('document', 'folder') AND b.changed AND (
    (b.exists_only_in_draft AND NOT b.deleted)
    OR (NOT b.exists_only_in_draft AND (NOT b.deleted OR t.trash_record IS NULL))
  )
  UNION
  SELECT f.draft_id, f.document_id, n.list_id
  FROM document_forks f
  JOIN documents d ON d.id = f.document_id
  JOIN tree_node_ids n ON n.id = f.document_id
  LEFT JOIN draft_tree_nodes b ON b.draft_id = f.draft_id AND b.id = f.document_id
  LEFT JOIN tree_nodes t ON t.id = f.document_id
  WHERE f.pending AND (NOT b.deleted OR (b.id IS NULL AND t.id IS NOT NULL AND t.trash_record IS NULL))
),
space_pending AS (
  SELECT p.*
  FROM pending p
  JOIN drafts d ON d.id = p.draft_id AND d.deleted_at IS NULL
  JOIN tree_lists tl ON tl.id = p.list_id AND tl.project_id IS NOT NULL
),
paths AS (
  SELECT p.draft_id, p.id, p.list_id, v.view, p.id AS ancestor_id, ''::text AS path
  FROM space_pending p
  CROSS JOIN (VALUES ('live'), ('draft')) v(view)
  UNION ALL
  SELECT p.draft_id, p.id, p.list_id, p.view, n.parent_id, concat_ws('/', n.segment, nullif(p.path, ''))
  FROM paths p
  LEFT JOIN draft_tree_nodes b ON p.view = 'draft' AND b.draft_id = p.draft_id AND b.id = p.ancestor_id
  LEFT JOIN tree_nodes t ON b.id IS NULL AND t.id = p.ancestor_id
  CROSS JOIN LATERAL (
    SELECT b.parent_id, b.segment WHERE b.id IS NOT NULL
    UNION ALL
    SELECT t.parent_id, t.segment WHERE t.id IS NOT NULL
  ) n
),
changes AS (
  SELECT draft_id, id, list_id,
    max(path) FILTER (WHERE view = 'live') AS live_path,
    max(path) FILTER (WHERE view = 'draft') AS draft_path
  FROM paths
  WHERE ancestor_id IS NULL
  GROUP BY draft_id, id, list_id
)
SELECT tl.project_id AS space_id, c.draft_id, d.name AS draft_name,
  d.work_id, w.handle AS work_handle, root.ref AS chat_ref,
  c.id AS node_id, c.live_path, c.draft_path
FROM changes c
JOIN tree_lists tl ON tl.id = c.list_id
JOIN drafts d ON d.id = c.draft_id
LEFT JOIN works w ON w.id = d.work_id
LEFT JOIN threads root ON d.work_id IS NULL AND root.draft_id = d.id AND root.root_thread_id = root.id
WHERE split_part(split_part(c.live_path, '/', 1), '~', 1) IN ('.mars', '.agents')
   OR split_part(split_part(c.draft_path, '/', 1), '~', 1) IN ('.mars', '.agents')
ORDER BY space_id, c.draft_id, coalesce(c.live_path, c.draft_path);

COMMIT;
