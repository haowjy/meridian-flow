WITH missing_personal AS (
  INSERT INTO "projects" ("user_id", "name", "is_personal")
  SELECT u."id", 'Personal', true
  FROM "users" u
  WHERE NOT EXISTS (
    SELECT 1
    FROM "projects" p
    WHERE p."user_id" = u."id"
      AND p."is_personal" = true
      AND p."deleted_at" IS NULL
  )
  ON CONFLICT DO NOTHING
  RETURNING "id", "user_id"
)
INSERT INTO "works" ("project_id", "created_by_user_id", "name", "is_no_work")
SELECT "id", "user_id", 'No Work', true
FROM missing_personal;
