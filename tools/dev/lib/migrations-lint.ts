function unquoteIdent(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/""/g, '"');
  }
  return trimmed;
}

/**
 * Splits Postgres SQL into top-level statements with comments removed and dollar-quoted
 * bodies replaced by `$$$$`, so comments and function bodies cannot match top-level DDL checks.
 */
export function extractTopLevelSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Line comment (includes Drizzle's `--> statement-breakpoint`).
    if (ch === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      current += " ";
      continue;
    }

    // Nested block comment.
    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      current += " ";
      continue;
    }

    // Single-quoted string literal; E'...' strings also allow backslash escapes.
    if (ch === "'") {
      const escapes = /(?:^|[^A-Za-z0-9_$])[Ee]$/.test(current);
      current += ch;
      i++;
      while (i < sql.length) {
        current += sql[i];
        if (escapes && sql[i] === "\\" && i + 1 < sql.length) {
          current += sql[i + 1];
          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          current += sql[i + 1];
          i += 2;
        } else if (sql[i] === "'") {
          i++;
          break;
        } else {
          i++;
        }
      }
      continue;
    }

    // Double-quoted identifier.
    if (ch === '"') {
      current += ch;
      i++;
      while (i < sql.length) {
        current += sql[i];
        if (sql[i] === '"' && sql[i + 1] === '"') {
          current += sql[i + 1];
          i += 2;
        } else if (sql[i] === '"') {
          i++;
          break;
        } else {
          i++;
        }
      }
      continue;
    }

    // Dollar-quoted literal (e.g. function bodies): blank the body so inner SQL is ignored.
    if (ch === "$") {
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const endIdx = sql.indexOf(tag, i + tag.length);
        current += "$$$$";
        i = endIdx === -1 ? sql.length : endIdx + tag.length;
        continue;
      }
    }

    if (ch === ";") {
      const normalized = current.replace(/\s+/g, " ").trim();
      if (normalized.length > 0) statements.push(normalized);
      current = "";
      i++;
      continue;
    }

    current += ch;
    i++;
  }

  const trailing = current.replace(/\s+/g, " ").trim();
  if (trailing.length > 0) statements.push(trailing);
  return statements;
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      current += ch;
      i++;
      while (i < text.length) {
        current += text[i];
        if (text[i] === quote && text[i + 1] === quote) {
          current += text[i + 1];
          i += 2;
        } else if (text[i] === quote) {
          i++;
          break;
        } else {
          i++;
        }
      }
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (ch === "," && depth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  const trimmed = current.trim();
  if (trimmed.length > 0) parts.push(trimmed);
  return parts;
}

type MigrationLintRule =
  | "drop-table"
  | "drop-column"
  | "alter-column-type"
  | "set-not-null"
  | "add-column-not-null"
  | "rename-table"
  | "rename-column";

interface MigrationLintViolation {
  rule: MigrationLintRule;
  target: string;
  statement: string;
}

const IDENT_RE = '(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)';
const QUALIFIED_IDENT_RE = `(?:${IDENT_RE}\\.)?(${IDENT_RE})`;
const DROP_TABLE_RE = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(.+?)(?:\s+(?:CASCADE|RESTRICT))?$/i;
const TABLE_NAME_RE = new RegExp(`^${QUALIFIED_IDENT_RE}$`);
const ALTER_TABLE_RE = new RegExp(
  `^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${QUALIFIED_IDENT_RE}\\s+(.+)$`,
  "i",
);
const RENAME_TABLE_RE = /^RENAME\s+TO\s+/i;
const RENAME_COLUMN_RE = new RegExp(
  `^RENAME\\s+(?:COLUMN\\s+)?(?!CONSTRAINT\\b|TO\\b)(${IDENT_RE})\\s+TO\\b`,
  "i",
);
// The COLUMN keyword is optional in Postgres: `ALTER TABLE t DROP c` drops column c.
const DROP_COLUMN_RE = new RegExp(
  `^DROP\\s+(?:COLUMN\\s+)?(?!CONSTRAINT\\b)(?:IF\\s+EXISTS\\s+)?(${IDENT_RE})(?=\\s|$)`,
  "i",
);
const ALTER_COLUMN_TYPE_RE = new RegExp(
  `^ALTER\\s+(?:COLUMN\\s+)?(${IDENT_RE})\\s+(?:SET\\s+DATA\\s+)?TYPE\\b`,
  "i",
);
const SET_NOT_NULL_RE = new RegExp(
  `^ALTER\\s+(?:COLUMN\\s+)?(${IDENT_RE})\\s+SET\\s+NOT\\s+NULL\\b`,
  "i",
);
const ADD_COLUMN_RE = new RegExp(
  `^ADD\\s+COLUMN\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT_RE})(?=\\s|$)`,
  "i",
);
const LINT_ALLOW_RE =
  /^\s*--\s*migration-lint:allow\s+(drop-table|drop-column|alter-column-type|set-not-null|add-column-not-null|rename-table|rename-column)\s+(\S+)\s+\S/i;

function parseLintAcknowledgments(sql: string): Set<string> {
  const allowed = new Set<string>();
  for (const line of sql.split(/\r?\n/)) {
    const match = LINT_ALLOW_RE.exec(line);
    if (match) {
      allowed.add(`${match[1].toLowerCase()} ${match[2].toLowerCase()}`);
    }
  }
  return allowed;
}

export function lintMigrationSql(input: { sql: string; tag: string }): void {
  const violations: MigrationLintViolation[] = [];
  for (const statement of extractTopLevelSqlStatements(input.sql)) {
    const dropTable = DROP_TABLE_RE.exec(statement);
    if (dropTable) {
      for (const rawTable of splitTopLevelCommas(dropTable[1])) {
        const tableMatch = TABLE_NAME_RE.exec(rawTable);
        const table = tableMatch ? unquoteIdent(tableMatch[1]) : rawTable;
        violations.push({ rule: "drop-table", target: table, statement });
      }
      continue;
    }

    const alterTable = ALTER_TABLE_RE.exec(statement);
    if (!alterTable) continue;
    const table = unquoteIdent(alterTable[1]);
    const body = alterTable[2];

    if (RENAME_TABLE_RE.test(body)) {
      violations.push({ rule: "rename-table", target: table, statement });
      continue;
    }
    const renameCol = RENAME_COLUMN_RE.exec(body);
    if (renameCol) {
      violations.push({
        rule: "rename-column",
        target: `${table}.${unquoteIdent(renameCol[1])}`,
        statement,
      });
      continue;
    }

    for (const clause of splitTopLevelCommas(body)) {
      const dropCol = DROP_COLUMN_RE.exec(clause);
      if (dropCol) {
        violations.push({
          rule: "drop-column",
          target: `${table}.${unquoteIdent(dropCol[1])}`,
          statement,
        });
        continue;
      }

      const alterType = ALTER_COLUMN_TYPE_RE.exec(clause);
      if (alterType) {
        violations.push({
          rule: "alter-column-type",
          target: `${table}.${unquoteIdent(alterType[1])}`,
          statement,
        });
        continue;
      }

      const setNotNull = SET_NOT_NULL_RE.exec(clause);
      if (setNotNull) {
        violations.push({
          rule: "set-not-null",
          target: `${table}.${unquoteIdent(setNotNull[1])}`,
          statement,
        });
        continue;
      }

      const addCol = ADD_COLUMN_RE.exec(clause);
      if (addCol && /\bNOT\s+NULL\b/i.test(clause) && !/\b(?:DEFAULT|GENERATED)\b/i.test(clause)) {
        violations.push({
          rule: "add-column-not-null",
          target: `${table}.${unquoteIdent(addCol[1])}`,
          statement,
        });
      }
    }
  }

  if (violations.length === 0) return;
  const acknowledged = parseLintAcknowledgments(input.sql);
  const unacknowledged = violations.filter(
    (v) => !acknowledged.has(`${v.rule} ${v.target.toLowerCase()}`),
  );
  if (unacknowledged.length === 0) return;

  const details = unacknowledged.map((v) => `  - ${v.rule} ${v.target}: ${v.statement}`).join("\n");
  const allows = [
    ...new Set(
      unacknowledged.map((v) => `  -- migration-lint:allow ${v.rule} ${v.target} <reason>`),
    ),
  ].join("\n");
  throw new Error(
    `Row-loss or breaking-change lint failed for migration ${input.tag}.sql:\n${details}\n` +
      `If intentional on populated tables (or after expand/contract), add comment(s) inside packages/database/src/migrations/${input.tag}.sql:\n${allows}`,
  );
}
