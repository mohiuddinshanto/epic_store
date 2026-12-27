import "dotenv/config";
import mysql from "mysql2/promise";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import yauzl from "yauzl";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const databaseArg = args.find((arg) => arg.startsWith("--database="))?.slice("--database=".length);
const keepArchivePath = args.find((arg) => arg.startsWith("--keep-archive="))?.slice("--keep-archive=".length);
if (!databaseArg) throw new Error("Usage: node scripts/test-backup-integration.mjs --database=<name ending _test> --confirm-db=<name>");
const url = new URL(process.env.DATABASE_URL ?? "");
url.pathname = `/${databaseArg}`;
const target = requireConfirmedDatabase(url.toString(), args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
const keyText = process.env.APP_ENCRYPTION_KEY;
if (!keyText || keyText.length < 32) throw new Error("APP_ENCRYPTION_KEY is required for the temporary local storage fixture");
const appKey = Buffer.from(keyText.slice(0, 32));
const encrypt = (value) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", appKey, iv);
  const content = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${content.toString("base64")}`;
};
const uid = randomUUID().replaceAll("-", "");
const ids = { user: `bkuser_${uid}`, category: `bkcat_${uid}`, product: `bkprod_${uid}`, productImage: `bkimg_${uid}`, order: `bkorder_${uid}`, history: `bkhistory_${uid}`, token: `bktoken_${uid}` };
const binaryTable = `BackupBinaryFixture_${uid}`;
const tempRoot = await mkdtemp(join(tmpdir(), "backup-phase1-integration-"));
const mediaRoot = join(tempRoot, "uploads");
const outputDir = join(tempRoot, "out");
const imageRefs = ["products/fixture/deep/product.png", "banners/home/desktop/hero.png", "categories/featured/icons/category.svg"];
let connection;
let previousConfig;
let configCreated = false;
let fixtureSeeded = false;

function parseCommandJson(stdout) {
  const positions = [...stdout.matchAll(/\n\{/g)];
  if (!positions.length) throw new Error("Backup CLI did not emit its JSON result");
  return JSON.parse(stdout.slice(positions.at(-1).index + 1));
}

function decryptValue(ciphertext, key) {
  if (typeof ciphertext !== "string") return null;
  const parts = ciphertext.split(".");
  if (parts.length !== 3) return null;
  const [iv, tag, content] = parts.map((part) => Buffer.from(part, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(content), decipher.final()]).toString("utf8"));
}

function collectSensitiveValues(value, output, parentKey = "") {
  if (typeof value === "string") {
    if (/password|secret|token|api.?key|private.?key|access.?key/i.test(parentKey) && value.length >= 8) output.add(value);
  } else if (Array.isArray(value)) {
    for (const child of value) collectSensitiveValues(child, output, parentKey);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) collectSensitiveValues(child, output, key);
  }
}

function containsAny(buffer, secretBytes, tail = Buffer.alloc(0)) {
  const haystack = Buffer.concat([tail, buffer]);
  for (const secret of secretBytes) if (haystack.includes(secret)) return true;
  const longest = Math.max(0, ...secretBytes.map((secret) => secret.length - 1));
  return { found: false, tail: longest ? haystack.subarray(Math.max(0, haystack.length - longest)) : Buffer.alloc(0) };
}

async function scanArchiveForSecrets(file, secrets) {
  const zip = await yauzl.openPromise(file, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  const encoded = [...secrets].map((value) => Buffer.from(value, "utf8")).filter((value) => value.length >= 8);
  let found = false;
  try {
    for await (const entry of zip.eachEntry()) {
      const stream = await zip.openReadStreamPromise(entry);
      let tail = Buffer.alloc(0);
      for await (const chunk of stream) {
        const match = containsAny(Buffer.from(chunk), encoded, tail);
        if (match === true) { found = true; break; }
        tail = match.tail;
      }
      if (found) break;
    }
  } finally { zip.close(); }
  return found;
}

function containsSecretInText(text, secrets) {
  return [...secrets].some((secret) => secret.length >= 8 && text.includes(secret));
}

function runVerify(file) {
  return spawnSync(process.execPath, [join(root, "scripts", "verify-backup.mjs"), file], { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
}

async function readSqlEntry(file) {
  const zip = await yauzl.openPromise(file, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName !== "database/database.sql") continue;
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      let bytes = 0;
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > 100 * 1024 * 1024) throw new Error("Seed-test SQL grew beyond its expected small size");
        chunks.push(chunk);
      }
      return Buffer.concat(chunks).toString("utf8");
    }
    throw new Error("Backup SQL entry is missing");
  } finally { zip.close(); }
}

try {
  await mkdir(outputDir, { recursive: true });
  for (const relative of imageRefs) {
    const path = join(mediaRoot, ...relative.split("/"));
    await mkdir(dirname(path), { recursive: true });
    const bytes = relative.endsWith(".svg")
      ? Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\"><text>বাংলা</text></svg>\n", "utf8")
      : Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64");
    await writeFile(path, bytes, { mode: 0o600 });
  }

  connection = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), database: target.database, charset: "utf8mb4", timezone: "Z", dateStrings: true });
  const [storeRows] = await connection.query("SELECT id, storageConfig, paymentConfig, emailConfig, courierConfig, aiConfig, updatedAt FROM StoreConfig WHERE id = 'store-config-singleton'");
  if (storeRows.length) previousConfig = { storageConfig: storeRows[0].storageConfig, updatedAt: storeRows[0].updatedAt };
  const knownSecrets = new Set();
  if (target.url.password) knownSecrets.add(decodeURIComponent(target.url.password));
  for (const [name, value] of Object.entries(process.env)) if (/APP_ENCRYPTION_KEY|SETTINGS_ENC_KEY|VAPID_PRIVATE_KEY/i.test(name) && value) knownSecrets.add(value);
  if (process.env.SETTINGS_ENC_KEY?.length >= 32) {
    const [trackingRows] = await connection.query("SELECT gaApiSecretEncrypted, metaAccessTokenEncrypted, tiktokAccessTokenEncrypted FROM TrackingSetting");
    const trackingKey = createHash("sha256").update(process.env.SETTINGS_ENC_KEY).digest();
    for (const row of trackingRows) for (const encrypted of Object.values(row)) {
      try { const decoded = decryptValue(encrypted, trackingKey); collectSensitiveValues({ token: decoded }, knownSecrets, "token"); } catch {}
    }
  }
  if (storeRows.length && process.env.APP_ENCRYPTION_KEY?.length >= 32) {
    for (const field of ["storageConfig", "paymentConfig", "emailConfig", "courierConfig", "aiConfig"]) {
      let config = storeRows[0][field];
      if (typeof config === "string") { try { config = JSON.parse(config); } catch {} }
      if (config?.encrypted) {
        try { collectSensitiveValues(decryptValue(config.encrypted, appKey), knownSecrets); } catch {}
      }
    }
  }
  await connection.query(`CREATE TABLE \`${binaryTable}\` (id VARCHAR(191) NOT NULL PRIMARY KEY, fixed BINARY(4) NULL, variable VARBINARY(16) NULL, payload MEDIUMBLOB NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await connection.query(`INSERT INTO \`${binaryTable}\` (id, fixed, variable, payload) VALUES (?, ?, ?, ?)`, [`binary-${uid}`, Buffer.from([0x00, 0xff, 0x42, 0x61]), Buffer.from([0x80, 0x00, 0x7f]), Buffer.from([0x00, 0x01, 0xfe, 0xff])]);
  const fixtureStorage = { provider: "local", folderPath: mediaRoot, publicBaseUrl: "https://backup-phase1.invalid/uploads" };
  const encryptedStorage = JSON.stringify({ encrypted: encrypt(fixtureStorage) });
  if (previousConfig) await connection.query("UPDATE StoreConfig SET storageConfig = ?, updatedAt = CURRENT_TIMESTAMP(3) WHERE id = 'store-config-singleton'", [encryptedStorage]);
  else {
    await connection.query("INSERT INTO StoreConfig (id, storeName, storageConfig, updatedAt) VALUES ('store-config-singleton', 'Backup fixture store', ?, CURRENT_TIMESTAMP(3))", [encryptedStorage]);
    configCreated = true;
  }

  await connection.beginTransaction();
  try {
    await connection.query("INSERT INTO User (id, name, email, passwordHash, role, image, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'CUSTOMER', NULL, '2020-01-02 03:04:05.000', '2020-01-02 03:04:05.000')", [ids.user, "ক্রেতা বাংলা", `backup-${uid}@example.invalid`, "fixture-not-a-real-password-hash"]);
    await connection.query("INSERT INTO Category (id, name, slug, image, createdAt) VALUES (?, ?, ?, ?, '2020-01-03 04:05:06.000')", [ids.category, "বাংলা বিভাগ", `backup-${uid}`, `https://backup-phase1.invalid/uploads/${imageRefs[2]}`]);
    await connection.query("INSERT INTO Product (id, categoryId, name, slug, description, price, salePrice, stock, images, productType, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, 123.45, NULL, 7, ?, 'SIMPLE', '2020-01-04 05:06:07.000', '2020-01-04 05:06:07.000')", [ids.product, ids.category, "বাংলা পণ্য", `backup-${uid}`, "UTF-8 বাংলা বর্ণনা", JSON.stringify(imageRefs.map((path) => `https://backup-phase1.invalid/uploads/${path}`))]);
    await connection.query("INSERT INTO ProductImage (id, productId, url, altText, title, sortOrder, isFeatured, createdAt) VALUES (?, ?, ?, ?, NULL, 0, 1, '2020-01-04 05:06:07.000')", [ids.productImage, ids.product, `https://backup-phase1.invalid/uploads/${imageRefs[0]}`, "বাংলা alt"]);
    const shipping = { name: "রহিম", address: "ঢাকা", optional: null, image: `https://backup-phase1.invalid/uploads/${imageRefs[1]}` };
    const items = [{ name: "বাংলা পণ্য", qty: 2, price: 123.45, categoryId: ids.category, image: `https://backup-phase1.invalid/uploads/${imageRefs[0]}` }];
    await connection.query("INSERT INTO `Order` (id, customerId, customerName, customerPhone, ipAddress, status, paymentMethod, paymentStatus, subtotal, shippingCharge, totalAmount, shippingDetails, orderItems, source, createdAt, updatedAt) VALUES (?, ?, ?, ?, '127.0.0.1', 'PENDING', 'COD', 'UNPAID', 246.90, 10.00, 256.90, ?, ?, NULL, '2020-01-05 06:07:08.000', '2020-01-05 06:07:08.000')", [ids.order, ids.user, "ক্রেতা বাংলা", "01800000001", JSON.stringify(shipping), JSON.stringify(items)]);
    await connection.query("INSERT INTO OrderStatusHistory (id, orderId, fromStatus, toStatus, paymentStatus, changedById, createdAt) VALUES (?, ?, NULL, 'PENDING', 'UNPAID', NULL, '2020-01-05 06:07:08.000')", [ids.history, ids.order]);
    await connection.query("INSERT INTO OrderSearchToken (id, orderId, token) VALUES (?, ?, 'n:bangla-fixture')", [ids.token, ids.order]);
    await connection.query("INSERT INTO OrderCategory (orderId, categoryId) VALUES (?, ?)", [ids.order, ids.category]);
    await connection.commit();
    fixtureSeeded = true;
  } catch (error) { await connection.rollback(); throw error; }

  const childEnv = { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: mediaRoot };
  const backupRun = spawnSync(process.execPath, [join(root, "scripts", "create-backup.mjs"), `--confirm-db=${target.database}`, "--out", outputDir, `--database=${target.database}`], { cwd: root, env: childEnv, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (backupRun.status !== 0) {
    let diagnostics = `${backupRun.stdout}\n${backupRun.stderr}`;
    for (const secret of knownSecrets) if (secret.length >= 8) diagnostics = diagnostics.replaceAll(secret, "[redacted]");
    throw new Error(`Backup CLI failed (exit ${backupRun.status}): ${diagnostics.slice(-4000)}`);
  }
  const result = parseCommandJson(backupRun.stdout);
  const archivePath = result.archive;
  if (keepArchivePath) { const preserved = resolve(keepArchivePath); await mkdir(dirname(preserved), { recursive: true }); await copyFile(archivePath, preserved); }
  const verifyRun = runVerify(archivePath);
  if (verifyRun.status !== 0 || !JSON.parse(verifyRun.stdout).status.includes("VERIFIED")) throw new Error("verify-backup rejected the fresh seeded archive");
  const sql = await readSqlEntry(archivePath);
  for (const expected of ["ক্রেতা বাংলা", "shippingDetails", "NULL", "2020-01-05 06:07:08.000", "OrderSearchToken", "X'00ff4261'", "X'80007f'"]) if (!sql.toLowerCase().includes(expected.toLowerCase())) {
    const binaryLines = sql.split("\n").filter((line) => line.toLowerCase().includes(binaryTable.toLowerCase()));
    throw new Error(`Exported SQL is missing fixture evidence: ${expected}; binary fixture lines=${JSON.stringify(binaryLines)}`);
  }

  const archiveStat = await stat(archivePath);
  const damagedPath = join(outputDir, "damaged-copy.zip");
  await copyFile(archivePath, damagedPath);
  const damaged = await import("node:fs/promises").then(({ open }) => open(damagedPath, "r+"));
  try {
    const byte = Buffer.alloc(1);
    const position = Math.max(64, Math.floor(archiveStat.size / 2));
    await damaged.read(byte, 0, 1, position);
    byte[0] ^= 0x01;
    await damaged.write(byte, 0, 1, position);
    await damaged.sync();
  } finally { await damaged.close(); }
  const tamperRun = runVerify(damagedPath);
  if (tamperRun.status === 0 || !tamperRun.stderr.includes('"status": "FAILED"')) throw new Error("verify-backup unexpectedly accepted a one-byte damaged archive");
  const archiveSecretMatch = await scanArchiveForSecrets(archivePath, knownSecrets);
  const logText = `${backupRun.stdout}\n${backupRun.stderr}\n${verifyRun.stdout}\n${verifyRun.stderr}\n${tamperRun.stdout}\n${tamperRun.stderr}`;
  const logSecretMatch = containsSecretInText(logText, knownSecrets);
  if (archiveSecretMatch || logSecretMatch) throw new Error("A known secret value was found in archive bytes or captured CLI logs");

  console.log(JSON.stringify({ status: "PASS", database: target.database, host: target.host, archiveBytes: archiveStat.size, preservedArchive: keepArchivePath ? resolve(keepArchivePath) : null, durationMs: result.durationMs, baseRssMiB: result.baseRssMiB, peakRssMiB: result.peakRssMiB, peakRssDeltaMiB: result.peakRssDeltaMiB, backupRows: result.totalRows, tableCounts: result.tableCounts, localFileCount: result.files.count, localFileBytes: result.files.bytes, nestedFixturePaths: imageRefs.length, verifierStatus: JSON.parse(verifyRun.stdout).status, tamperVerifierStatus: JSON.parse(tamperRun.stderr).status, secretCandidatesChecked: knownSecrets.size, archiveSecretMatches: 0, logSecretMatches: 0 }, null, 2));
  await rm(tempRoot, { recursive: true, force: true });
} finally {
  if (connection && fixtureSeeded) {
    try {
      await connection.query("DELETE FROM OrderSearchToken WHERE orderId = ?", [ids.order]);
      await connection.query("DELETE FROM OrderCategory WHERE orderId = ?", [ids.order]);
      await connection.query("DELETE FROM OrderStatusHistory WHERE orderId = ?", [ids.order]);
      await connection.query("DELETE FROM `Order` WHERE id = ?", [ids.order]);
      await connection.query("DELETE FROM ProductImage WHERE id = ?", [ids.productImage]);
      await connection.query("DELETE FROM Product WHERE id = ?", [ids.product]);
      await connection.query("DELETE FROM Category WHERE id = ?", [ids.category]);
      await connection.query("DELETE FROM User WHERE id = ?", [ids.user]);
    } catch {}
  }
  if (connection) {
    await connection.query(`DROP TABLE IF EXISTS \`${binaryTable}\``).catch(() => {});
    try {
      if (configCreated) await connection.query("DELETE FROM StoreConfig WHERE id = 'store-config-singleton'");
      else if (previousConfig) await connection.query("UPDATE StoreConfig SET storageConfig = ?, updatedAt = ? WHERE id = 'store-config-singleton'", [previousConfig.storageConfig, previousConfig.updatedAt]);
    } catch {}
    await connection.end().catch(() => {});
  }
  await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}
