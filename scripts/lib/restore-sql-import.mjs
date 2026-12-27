const IDENTIFIER = "(?:`(?:``|[^`])+`|[A-Za-z_][A-Za-z0-9_$]*)";

function unquoteIdentifier(value) {
  if (value.startsWith("`") && value.endsWith("`")) return value.slice(1, -1).replaceAll("``", "`");
  return value;
}

function matchesSingleIdentifier(value) {
  return new RegExp(`^${IDENTIFIER}$`).test(value);
}

function readQuotedIdentifier(sql, state) {
  if (sql[state.index] !== "`") throw new Error("Expected a quoted identifier");
  state.index += 1;
  let value = "";
  while (state.index < sql.length) {
    const character = sql[state.index++];
    if (character !== "`") {
      value += character;
      continue;
    }
    if (sql[state.index] === "`") {
      state.index += 1;
      value += "`";
      continue;
    }
    if (!value) throw new Error("Empty identifier");
    return value;
  }
  throw new Error("Unterminated quoted identifier");
}

function expect(sql, state, text) {
  if (!sql.startsWith(text, state.index)) throw new Error(`Expected ${text}`);
  state.index += text.length;
}

function readLiteral(sql, state) {
  const start = state.index;
  if (sql.startsWith("NULL", start)) {
    state.index += 4;
    return;
  }
  if (sql.startsWith("X'", start)) {
    state.index += 2;
    const hexStart = state.index;
    while (/[0-9a-f]/i.test(sql[state.index] || "")) state.index += 1;
    if ((state.index - hexStart) % 2 !== 0 || sql[state.index] !== "'") throw new Error("Malformed hexadecimal literal");
    state.index += 1;
    return;
  }
  if (sql[state.index] === "'") {
    state.index += 1;
    while (state.index < sql.length) {
      const character = sql[state.index++];
      if (character === "\n" || character === "\r") throw new Error("Raw newline in string literal");
      if (character === "\\") {
        if (state.index >= sql.length) throw new Error("Incomplete string escape");
        state.index += 1;
      } else if (character === "'") {
        if (sql[state.index] === "'") state.index += 1;
        else return;
      }
    }
    throw new Error("Unterminated string literal");
  }
  const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(sql.slice(start));
  if (!number) throw new Error("Expected an exporter literal");
  state.index += number[0].length;
}

/** Parse only the exact INSERT shape emitted by exportDatabaseSql. */
export function parseRestoreInsert(statement) {
  try {
    const sql = String(statement ?? "").trim();
    const body = sql.endsWith(";") ? sql.slice(0, -1) : sql;
    const state = { index: 0 };
    expect(body, state, "INSERT INTO `");
    state.index -= 1;
    const table = readQuotedIdentifier(body, state);
    expect(body, state, " (");

    const columns = [];
    while (true) {
      columns.push(readQuotedIdentifier(body, state));
      if (body.startsWith(", ", state.index)) state.index += 2;
      else break;
    }
    if (new Set(columns).size !== columns.length) throw new Error("Duplicate INSERT column");
    expect(body, state, ") VALUES ");

    let tupleCount = 0;
    while (true) {
      expect(body, state, "(");
      let valueCount = 0;
      while (true) {
        readLiteral(body, state);
        valueCount += 1;
        if (body[state.index] === ",") state.index += 1;
        else break;
      }
      if (valueCount !== columns.length) throw new Error("INSERT value count does not match column count");
      expect(body, state, ")");
      tupleCount += 1;
      if (body.startsWith(",(", state.index)) state.index += 1;
      else break;
    }
    if (!tupleCount || state.index !== body.length) throw new Error("Unexpected or trailing INSERT syntax");
    return { table, columns, tupleCount };
  } catch {
    return null;
  }
}

export function isAllowedRestoreStatement(statement, stageDatabase, sourceDatabase = stageDatabase, allowedTables = null, expectedColumns = null) {
  const sql = String(statement ?? "").trim().replace(/;\s*$/, "");
  const databases = [stageDatabase, sourceDatabase].filter(value => typeof value === "string" && /^[A-Za-z0-9_]+$/.test(value));
  if (!sql || !databases.length) return false;

  const createDatabase = new RegExp(`^CREATE\\s+DATABASE(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+(${IDENTIFIER})(?:\\s+CHARACTER\\s+SET\\s+(${IDENTIFIER}))?(?:\\s+COLLATE\\s+(${IDENTIFIER}))?$`, "i").exec(sql);
  if (createDatabase) return databases.includes(unquoteIdentifier(createDatabase[1]));

  const useDatabase = new RegExp(`^USE\\s+(${IDENTIFIER})$`, "i").exec(sql);
  if (useDatabase) return databases.includes(unquoteIdentifier(useDatabase[1]));

  if (/^SET\s+NAMES\s+utf8mb4$/i.test(sql)) return true;
  if (/^SET\s+FOREIGN_KEY_CHECKS\s*=\s*[01]$/i.test(sql)) return true;

  const createTable = new RegExp(`^CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+(${IDENTIFIER})\\s+\\(`, "i").exec(sql);
  if (createTable) return matchesSingleIdentifier(createTable[1]);

  if (/^INSERT\s+INTO\b/i.test(sql)) {
    const parsed = parseRestoreInsert(sql);
    if (!parsed || (allowedTables && !allowedTables.some(name => name.toLowerCase() === parsed.table.toLowerCase()))) return false;
    if (expectedColumns && (!Array.isArray(expectedColumns) || expectedColumns.length !== parsed.columns.length
      || expectedColumns.some((name, index) => name !== parsed.columns[index]))) return false;
    return true;
  }
  return false;
}
