// Structured URL rewriting for backup/restore domain and storage-base migrations.
// SQL compatible with both MariaDB 10.4 and MySQL 8 (no JSON_TABLE).
// Strictly skips historical/audit/rendered-email fields (ActivityLog, OrderDeletionAudit, FailedEmail).

export const SCALAR_URL_COLUMNS = [
  { table: "User", column: "image", pk: "id" },
  { table: "Category", column: "image", pk: "id" },
  { table: "AttributeValue", column: "image", pk: "id" },
  { table: "ProductVariation", column: "image", pk: "id" },
  { table: "StoreConfig", column: "logoUrl", pk: "id" },
  { table: "ProductImage", column: "url", pk: "id" },
  { table: "MediaAsset", column: "url", pk: "id" },
  { table: "TrackingSetting", column: "advancedGtmScriptUrl", pk: "id" },
];

export const JSON_URL_COLUMNS = [
  { table: "Product", column: "images", pk: "id" },
  { table: "Product", column: "productAttributes", pk: "id" },
  { table: "Product", column: "variants", pk: "id" },
  { table: "Product", column: "variationImages", pk: "id" },
  { table: "ProductVariation", column: "gallery", pk: "id" },
  { table: "Order", column: "orderItems", pk: "id" },
  { table: "AbandonedCheckout", column: "items", pk: "sessionId" },
  { table: "StoreConfig", column: "homePageConfig", pk: "id" },
  { table: "StoreConfig", column: "heroBannerConfig", pk: "id" },
  { table: "StoreConfig", column: "navigationConfig", pk: "id" },
  { table: "StoreConfig", column: "themeSettings", pk: "id" },
  { table: "StoreConfig", column: "chatConfig", pk: "id" },
  { table: "StoreConfig", column: "marketingPixels", pk: "id" },
  { table: "StoreConfig", column: "paymentConfig", pk: "id" },
  { table: "StoreConfig", column: "emailConfig", pk: "id" },
  { table: "StoreConfig", column: "courierConfig", pk: "id" },
  { table: "StoreConfig", column: "storageConfig", pk: "id" },
  { table: "StoreConfig", column: "aiConfig", pk: "id" },
  { table: "StoreConfig", column: "checkoutForm", pk: "id" },
  { table: "StoreConfig", column: "shippingConfig", pk: "id" },
];

const quoteId = name => `\`${String(name).replaceAll("`", "``")}\``;

export function normalizeBaseUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("Base URL must be a non-empty string");
  const parsed = new URL(raw.trim());
  if (!/^https?:$/.test(parsed.protocol)) throw new Error(`Base URL must use HTTP or HTTPS: ${raw}`);
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Base URL cannot contain credentials, query parameters, or fragments");
  }
  const host = parsed.host.toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, "");
  return { protocol: parsed.protocol.toLowerCase(), host, path, normalized: `${parsed.protocol.toLowerCase()}//${host}${path}` };
}

/**
 * Match `candidate` against `oldBase` strictly on URL scheme/host/path boundary.
 * - Matches both http:// and https:// for the old host (handles http -> https upgrades).
 * - Rejects look-alike hosts (example.com.evil.com, notexample.com) because host must match verbatim.
 * - Rejects path prefix partial matches (/uploads vs /uploads2) because next char must be end, "/", "?", or "#".
 */
export function rewriteUrlString(candidate, oldBase, newBase) {
  if (typeof candidate !== "string") return { value: candidate, changed: false, rule: null };
  const trimmed = candidate.trim();
  if (!/^https?:\/\//i.test(trimmed)) return { value: candidate, changed: false, rule: null };

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { value: candidate, changed: false, rule: null };
  }
  if (!/^https?:$/.test(parsed.protocol)) return { value: candidate, changed: false, rule: null };
  if (parsed.host.toLowerCase() !== oldBase.host) return { value: candidate, changed: false, rule: null };

  const candidatePath = parsed.pathname;
  const oldPath = oldBase.path;
  if (oldPath) {
    if (candidatePath !== oldPath && !candidatePath.startsWith(`${oldPath}/`)) {
      return { value: candidate, changed: false, rule: null };
    }
  }
  const remainderPath = oldPath ? candidatePath.slice(oldPath.length) : candidatePath;
  const suffix = `${remainderPath}${parsed.search}${parsed.hash}`;
  const rewritten = `${newBase.normalized}${suffix}`;
  if (rewritten === trimmed) return { value: candidate, changed: false, rule: null };

  const leading = candidate.slice(0, candidate.indexOf(trimmed));
  const trailing = candidate.slice(candidate.indexOf(trimmed) + trimmed.length);
  const rule = oldBase.path !== newBase.path
    ? "base-path-prefix"
    : parsed.protocol.toLowerCase() !== newBase.protocol
      ? "scheme-and-host"
      : "host-prefix";
  return { value: `${leading}${rewritten}${trailing}`, changed: true, rule };
}

export function rewriteJsonValue(node, oldBase, newBase, stats = { replacements: 0, rules: {}, skippedExternal: 0 }) {
  if (typeof node === "string") {
    const res = rewriteUrlString(node, oldBase, newBase);
    if (res.changed) {
      stats.replacements += 1;
      stats.rules[res.rule] = (stats.rules[res.rule] || 0) + 1;
      return res.value;
    }
    if (/^https?:\/\//i.test(node.trim())) stats.skippedExternal += 1;
    return node;
  }
  if (Array.isArray(node)) {
    let changed = false;
    const out = node.map(item => {
      const prev = stats.replacements;
      const next = rewriteJsonValue(item, oldBase, newBase, stats);
      if (stats.replacements !== prev) changed = true;
      return next;
    });
    return changed ? out : node;
  }
  if (node && typeof node === "object") {
    let changed = false;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      // Never touch encrypted envelopes during URL rewriting
      if (k === "encrypted" && typeof v === "string") {
        out[k] = v;
        continue;
      }
      const prev = stats.replacements;
      const next = rewriteJsonValue(v, oldBase, newBase, stats);
      if (stats.replacements !== prev) changed = true;
      out[k] = next;
    }
    return changed ? out : node;
  }
  return node;
}

export async function rewriteDatabaseUrls(connection, database, { oldBaseUrl, newBaseUrl, dryRun = false, batchSize = 500 } = {}) {
  const oldBase = normalizeBaseUrl(oldBaseUrl);
  const newBase = normalizeBaseUrl(newBaseUrl);
  if (oldBase.normalized === newBase.normalized) {
    return { status: "NOOP", dryRun, oldBaseUrl: oldBase.normalized, newBaseUrl: newBase.normalized, totalRowsChanged: 0, totalReplacements: 0, columns: {}, skippedExternal: 0 };
  }

  const [tableRows] = await connection.query(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE'",
    [database]
  );
  const tableMap = new Map(tableRows.map(r => [String(r.name).toLowerCase(), String(r.name)]));

  const columnsReport = {};
  let totalRowsChanged = 0;
  let totalReplacements = 0;
  let skippedExternal = 0;

  async function resolveColumn(table, column) {
    const actualTable = tableMap.get(table.toLowerCase());
    if (!actualTable) return null;
    const [cols] = await connection.query(
      "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?",
      [database, actualTable]
    );
    const actualCol = cols.find(c => String(c.name).toLowerCase() === column.toLowerCase())?.name;
    if (!actualCol) return null;
    return { table: actualTable, column: actualCol };
  }

  // 1. Scalar URL columns
  for (const spec of SCALAR_URL_COLUMNS) {
    const resolved = await resolveColumn(spec.table, spec.column);
    if (!resolved) continue;
    const key = `${resolved.table}.${resolved.column}`;
    const colStats = { rowsChanged: 0, replacements: 0, rules: {}, skippedExternal: 0 };
    let lastPk = null;
    while (true) {
      const where = lastPk === null
        ? `WHERE ${quoteId(resolved.column)} IS NOT NULL`
        : `WHERE ${quoteId(resolved.column)} IS NOT NULL AND ${quoteId(spec.pk)} > ?`;
      const params = lastPk === null ? [] : [lastPk];
      const [rows] = await connection.query(
        `SELECT ${quoteId(spec.pk)} AS pk, ${quoteId(resolved.column)} AS val FROM ${quoteId(database)}.${quoteId(resolved.table)} ${where} ORDER BY ${quoteId(spec.pk)} LIMIT ${Number(batchSize)}`,
        params
      );
      if (!rows.length) break;
      for (const row of rows) {
        lastPk = row.pk;
        const res = rewriteUrlString(row.val, oldBase, newBase);
        if (res.changed) {
          colStats.rowsChanged += 1;
          colStats.replacements += 1;
          colStats.rules[res.rule] = (colStats.rules[res.rule] || 0) + 1;
          if (!dryRun) {
            await connection.query(
              `UPDATE ${quoteId(database)}.${quoteId(resolved.table)} SET ${quoteId(resolved.column)}=? WHERE ${quoteId(spec.pk)}=?`,
              [res.value, row.pk]
            );
          }
        } else if (typeof row.val === "string" && /^https?:\/\//i.test(row.val.trim())) {
          colStats.skippedExternal += 1;
        }
      }
      if (rows.length < batchSize) break;
    }
    if (colStats.rowsChanged > 0 || colStats.skippedExternal > 0) columnsReport[key] = colStats;
    totalRowsChanged += colStats.rowsChanged;
    totalReplacements += colStats.replacements;
    skippedExternal += colStats.skippedExternal;
  }

  // 2. JSON URL columns (structural parse + walk + serialize)
  for (const spec of JSON_URL_COLUMNS) {
    const resolved = await resolveColumn(spec.table, spec.column);
    if (!resolved) continue;
    const key = `${resolved.table}.${resolved.column}`;
    const colStats = { rowsChanged: 0, replacements: 0, rules: {}, skippedExternal: 0 };
    let lastPk = null;
    while (true) {
      const where = lastPk === null
        ? `WHERE ${quoteId(resolved.column)} IS NOT NULL`
        : `WHERE ${quoteId(resolved.column)} IS NOT NULL AND ${quoteId(spec.pk)} > ?`;
      const params = lastPk === null ? [] : [lastPk];
      const [rows] = await connection.query(
        `SELECT ${quoteId(spec.pk)} AS pk, ${quoteId(resolved.column)} AS val FROM ${quoteId(database)}.${quoteId(resolved.table)} ${where} ORDER BY ${quoteId(spec.pk)} LIMIT ${Number(batchSize)}`,
        params
      );
      if (!rows.length) break;
      for (const row of rows) {
        lastPk = row.pk;
        let parsed = row.val;
        const wasString = typeof parsed === "string";
        if (wasString) {
          try { parsed = JSON.parse(parsed); } catch { continue; }
        }
        const before = colStats.replacements;
        const updated = rewriteJsonValue(parsed, oldBase, newBase, colStats);
        if (colStats.replacements > before) {
          colStats.rowsChanged += 1;
          if (!dryRun) {
            await connection.query(
              `UPDATE ${quoteId(database)}.${quoteId(resolved.table)} SET ${quoteId(resolved.column)}=? WHERE ${quoteId(spec.pk)}=?`,
              [JSON.stringify(updated), row.pk]
            );
          }
        }
      }
      if (rows.length < batchSize) break;
    }
    if (colStats.rowsChanged > 0 || colStats.skippedExternal > 0) columnsReport[key] = colStats;
    totalRowsChanged += colStats.rowsChanged;
    totalReplacements += colStats.replacements;
    skippedExternal += colStats.skippedExternal;
  }

  return {
    status: dryRun ? "DRY_RUN_URL_REWRITE" : "URL_REWRITE_DONE",
    dryRun,
    oldBaseUrl: oldBase.normalized,
    newBaseUrl: newBase.normalized,
    totalRowsChanged,
    totalReplacements,
    skippedExternal,
    columns: columnsReport,
  };
}
