import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// Handles re-encryption of database secrets when restoring under a new APP_ENCRYPTION_KEY / SETTINGS_ENC_KEY.
// Old keys are never accepted via CLI flags, never persisted, and never logged.

export const STORE_CONFIG_ENCRYPTED_COLUMNS = [
  "paymentConfig",
  "emailConfig",
  "courierConfig",
  "storageConfig",
  "aiConfig",
];

export const TRACKING_ENCRYPTED_COLUMNS = [
  "gaApiSecretEncrypted",
  "metaAccessTokenEncrypted",
  "tiktokAccessTokenEncrypted",
];

const quoteId = name => `\`${String(name).replaceAll("`", "``")}\``;

function deriveAppKey(secret) {
  if (!secret || secret.length < 32) throw new Error("APP_ENCRYPTION_KEY must be at least 32 characters");
  return Buffer.from(secret.slice(0, 32));
}

function deriveTrackingKey(secret) {
  if (!secret || secret.length < 32) throw new Error("SETTINGS_ENC_KEY must be at least 32 characters");
  return createHash("sha256").update(secret).digest();
}

function decryptEnvelope(ciphertext, keyBuffer) {
  const parts = String(ciphertext).split(".");
  if (parts.length !== 3 || parts.some(p => !p)) throw new Error("Unsupported encrypted secret envelope format");
  const [iv, tag, body] = parts.map(p => Buffer.from(p, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", keyBuffer, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}

function encryptEnvelope(plaintext, keyBuffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBuffer, iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${body.toString("base64")}`;
}

/**
 * Atomically validate and re-encrypt all encrypted columns in `database` (typically `stageDb`).
 * - Decrypts ALL values into memory first; if ANY value fails to decrypt (missing/wrong old key or corrupt tag),
 *   throws BEFORE writing a single row (never writes half-converted secrets).
 * - Never includes plaintext or key material in return values or error messages.
 */
export async function reencryptDatabaseSecrets(connection, database, {
  oldAppKey,
  newAppKey,
  oldTrackingKey,
  newTrackingKey,
  dryRun = false,
} = {}) {
  const [tables] = await connection.query(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE'",
    [database]
  );
  const tableMap = new Map(tables.map(r => [String(r.name).toLowerCase(), String(r.name)]));

  const plannedWrites = [];
  const counts = { storeConfig: 0, trackingSetting: 0, columns: {} };
  const discoveredCallbacks = [];

  // 1. StoreConfig encrypted JSON wrappers
  const storeTable = tableMap.get("storeconfig");
  if (storeTable) {
    const [cols] = await connection.query(
      "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?",
      [database, storeTable]
    );
    const colMap = new Map(cols.map(c => [String(c.name).toLowerCase(), String(c.name)]));
    const presentCols = STORE_CONFIG_ENCRYPTED_COLUMNS.map(c => colMap.get(c.toLowerCase())).filter(Boolean);
    if (presentCols.length) {
      const selectSql = `SELECT id, ${presentCols.map(quoteId).join(", ")} FROM ${quoteId(database)}.${quoteId(storeTable)}`;
      const [rows] = await connection.query(selectSql);
      const pending = [];
      for (const row of rows) {
        for (const col of presentCols) {
          const raw = row[col];
          if (raw == null) continue;
          let wrapper = raw;
          if (typeof wrapper === "string") {
            try { wrapper = JSON.parse(wrapper); } catch { continue; }
          }
          if (!wrapper || typeof wrapper !== "object" || typeof wrapper.encrypted !== "string" || !wrapper.encrypted) continue;
          pending.push({ id: row.id, col, wrapper });
        }
      }
      if (pending.length) {
        if (!oldAppKey || oldAppKey.length < 32) {
          throw new Error("Encrypted StoreConfig secrets require OLD_APP_ENCRYPTION_KEY (at least 32 characters) to decrypt and re-encrypt");
        }
        const sourceKey = deriveAppKey(oldAppKey);
        const destKey = deriveAppKey(newAppKey);
        for (const item of pending) {
          let plaintext;
          try {
            plaintext = decryptEnvelope(item.wrapper.encrypted, sourceKey);
          } catch {
            throw new Error(`Failed to decrypt StoreConfig.${item.col} with the supplied OLD_APP_ENCRYPTION_KEY; database left unchanged`);
          }
          // Inspect non-secret callback URLs in paymentConfig for post-restore checklist
          if (item.col.toLowerCase() === "paymentconfig") {
            try {
              const obj = JSON.parse(plaintext);
              for (const provider of ["bkash", "nagad", "sslcommerz"]) {
                const section = obj?.[provider];
                if (section && typeof section === "object") {
                  for (const [k, v] of Object.entries(section)) {
                    if (/callback|ipn|return|success|fail|cancel|webhook/i.test(k) && typeof v === "string" && /^https?:\/\//i.test(v)) {
                      discoveredCallbacks.push({ provider, field: k, url: v });
                    }
                  }
                }
              }
            } catch {
              // ignore non-JSON paymentConfig inspection
            }
          }
          const updatedWrapper = { ...item.wrapper, encrypted: encryptEnvelope(plaintext, destKey) };
          plannedWrites.push({
            sql: `UPDATE ${quoteId(database)}.${quoteId(storeTable)} SET ${quoteId(item.col)}=? WHERE id=?`,
            params: [JSON.stringify(updatedWrapper), item.id],
          });
          counts.storeConfig += 1;
          const label = `StoreConfig.${item.col}`;
          counts.columns[label] = (counts.columns[label] || 0) + 1;
        }
      }
    }
  }

  // 2. TrackingSetting encrypted string columns
  const trackingTable = tableMap.get("trackingsetting");
  if (trackingTable) {
    const [cols] = await connection.query(
      "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?",
      [database, trackingTable]
    );
    const colMap = new Map(cols.map(c => [String(c.name).toLowerCase(), String(c.name)]));
    const presentCols = TRACKING_ENCRYPTED_COLUMNS.map(c => colMap.get(c.toLowerCase())).filter(Boolean);
    if (presentCols.length) {
      const selectSql = `SELECT id, ${presentCols.map(quoteId).join(", ")} FROM ${quoteId(database)}.${quoteId(trackingTable)}`;
      const [rows] = await connection.query(selectSql);
      const pending = [];
      for (const row of rows) {
        for (const col of presentCols) {
          const val = row[col];
          if (typeof val === "string" && val.length > 0) pending.push({ id: row.id, col, value: val });
        }
      }
      if (pending.length) {
        if (!oldTrackingKey || oldTrackingKey.length < 32) {
          throw new Error("Encrypted TrackingSetting secrets require OLD_SETTINGS_ENC_KEY (at least 32 characters) to decrypt and re-encrypt");
        }
        const sourceKey = deriveTrackingKey(oldTrackingKey);
        const destKey = deriveTrackingKey(newTrackingKey);
        for (const item of pending) {
          let plaintext;
          try {
            plaintext = decryptEnvelope(item.value, sourceKey);
          } catch {
            throw new Error(`Failed to decrypt TrackingSetting.${item.col} with the supplied OLD_SETTINGS_ENC_KEY; database left unchanged`);
          }
          plannedWrites.push({
            sql: `UPDATE ${quoteId(database)}.${quoteId(trackingTable)} SET ${quoteId(item.col)}=? WHERE id=?`,
            params: [encryptEnvelope(plaintext, destKey), item.id],
          });
          counts.trackingSetting += 1;
          const label = `TrackingSetting.${item.col}`;
          counts.columns[label] = (counts.columns[label] || 0) + 1;
        }
      }
    }
  }

  // Apply all updates only after every single decrypt succeeded
  if (!dryRun && plannedWrites.length) {
    await connection.beginTransaction();
    try {
      for (const w of plannedWrites) await connection.query(w.sql, w.params);
      await connection.commit();
    } catch (err) {
      await connection.rollback();
      throw err;
    }
  }

  return {
    status: dryRun ? "DRY_RUN_REENCRYPT" : "REENCRYPTED",
    dryRun,
    totalSecretsReencrypted: plannedWrites.length,
    counts,
    discoveredCallbacks,
  };
}
