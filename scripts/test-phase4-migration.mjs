import "dotenv/config";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import mysql from "mysql2/promise";
import { rewriteDatabaseUrls, rewriteUrlString, normalizeBaseUrl } from "./lib/url-rewriter.mjs";
import { reencryptDatabaseSecrets } from "./lib/secret-reencrypt.mjs";
import { generatePostRestoreChecklist } from "./lib/post-restore-checklist.mjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
const check = args.find(a => a.startsWith("--case="))?.slice("--case=".length) || "ALL";

const OLD_APP_KEY = randomBytes(24).toString("hex"); // 48 chars
const NEW_APP_KEY = randomBytes(24).toString("hex"); // 48 chars
const OLD_TRACKING_KEY = randomBytes(24).toString("hex"); // 48 chars
const NEW_TRACKING_KEY = randomBytes(24).toString("hex"); // 48 chars
const WRONG_KEY = randomBytes(24).toString("hex");

const TEST_SECRETS = {
  bkashPassword: `bkash-${randomBytes(8).toString("hex")}`,
  nagadPrivate: `nagad-${randomBytes(8).toString("hex")}`,
  sslPassword: `ssl-${randomBytes(8).toString("hex")}`,
  smtpPassword: `smtp-${randomBytes(8).toString("hex")}`,
  courierSecret: `courier-${randomBytes(8).toString("hex")}`,
  s3Secret: `s3-${randomBytes(8).toString("hex")}`,
  aiApiKey: `ai-${randomBytes(8).toString("hex")}`,
  gaSecret: `ga-${randomBytes(8).toString("hex")}`,
  metaToken: `meta-${randomBytes(8).toString("hex")}`,
  tiktokToken: `tiktok-${randomBytes(8).toString("hex")}`,
};
const ALL_PLAINTEXTS = [OLD_APP_KEY, NEW_APP_KEY, OLD_TRACKING_KEY, NEW_TRACKING_KEY, WRONG_KEY, ...Object.values(TEST_SECRETS)];

function encApp(obj, keyStr) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyStr.slice(0, 32)), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final()]);
  return JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${body.toString("base64")}` });
}
function decApp(wrapper, keyStr) {
  const obj = typeof wrapper === "string" ? JSON.parse(wrapper) : wrapper;
  const [iv, tag, body] = String(obj.encrypted).split(".").map(p => Buffer.from(p, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyStr.slice(0, 32)), iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8"));
}
function encTracking(text, keyStr) {
  const key = createHash("sha256").update(keyStr).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${body.toString("base64")}`;
}
function decTracking(value, keyStr) {
  const key = createHash("sha256").update(keyStr).digest();
  const [iv, tag, body] = String(value).split(".").map(p => Buffer.from(p, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}

function runNode(scriptArgs, env) {
  return new Promise((resolveRun, reject) => {
    const proc = spawn(process.execPath, scriptArgs, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", c => { stdout += c; });
    proc.stderr.on("data", c => { stderr += c; });
    proc.once("error", reject);
    proc.once("close", (code, signal) => resolveRun({ code, signal, stdout, stderr }));
  });
}

function lastJson(text) {
  const match = [...text.matchAll(/\n\{/g)].at(-1);
  if (!match) return JSON.parse(text.trim());
  return JSON.parse(text.slice(match.index + 1));
}

function containsAnySecret(text) {
  const str = String(text ?? "");
  return ALL_PLAINTEXTS.filter(s => str.includes(s)).length;
}

const tempRoot = await mkdtemp(join(tmpdir(), "phase4-test-"));
const uploadsOld = join(tempRoot, "uploads-old");
const uploadsNew = join(tempRoot, "uploads-new");
const archivePath = join(tempRoot, "phase4-source.zip");
await mkdir(join(uploadsOld, "products", "fixture", "deep"), { recursive: true });
await mkdir(uploadsNew, { recursive: true });

let conn;
let schemasBefore = new Set();
let checklistPath;
let capturedLogs = "";
let appProc;

const OLD_DOMAIN = "https://old-store.example.com";
const NEW_DOMAIN = "https://new-store.example.org";
const OLD_UPLOADS = `${OLD_DOMAIN}/uploads`;
const NEW_UPLOADS = `${NEW_DOMAIN}/media`;

try {
  conn = await mysql.createConnection({
    host: target.url.hostname,
    port: Number(target.url.port || 3306),
    user: decodeURIComponent(target.url.username),
    password: decodeURIComponent(target.url.password),
    database: target.database,
    charset: "utf8mb4",
  });
  const [sRows] = await conn.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA");
  schemasBefore = new Set(sRows.map(r => r.name));

  // Seed URL + Secret fixtures into disposable database
  const uid = randomUUID().slice(0, 8);
  const catId = `p4cat_${uid}`;
  const prodId = `p4prod_${uid}`;
  const imgId = `p4img_${uid}`;
  const userId = `p4user_${uid}`;
  const orderId = `p4order_${uid}`;
  const sessToken = `p4sess_${randomBytes(12).toString("hex")}`;

  const oldPayment = {
    bkash: { enabled: true, password: TEST_SECRETS.bkashPassword, callbackUrl: `${OLD_DOMAIN}/api/payments/bkash/callback` },
    nagad: { enabled: true, privateKey: TEST_SECRETS.nagadPrivate, callbackUrl: `${OLD_DOMAIN}/api/payments/nagad/callback` },
    sslcommerz: { enabled: true, storePassword: TEST_SECRETS.sslPassword, ipnUrl: `${OLD_DOMAIN}/api/payments/ssl/ipn`, successUrl: `${OLD_DOMAIN}/checkout/success` },
  };
  const oldEmail = { host: "smtp.example.invalid", password: TEST_SECRETS.smtpPassword };
  const oldCourier = { steadfast: { secretKey: TEST_SECRETS.courierSecret } };
  const oldStorage = { provider: "local", folderPath: uploadsOld, publicBaseUrl: OLD_UPLOADS };
  const oldAi = { apiKey: TEST_SECRETS.aiApiKey };

  await conn.query("UPDATE StoreConfig SET logoUrl=?, homePageConfig=?, heroBannerConfig=?, navigationConfig=?, paymentConfig=?, emailConfig=?, courierConfig=?, storageConfig=?, aiConfig=?, updatedAt=CURRENT_TIMESTAMP(3) WHERE id='store-config-singleton'", [
    `${OLD_UPLOADS}/brand/logo.png`,
    JSON.stringify({ banner: `${OLD_UPLOADS}/home/b1.png`, httpBanner: `http://old-store.example.com/uploads/home/b2.png`, external: "https://cdn.other.example/img.png", lookalike1: "https://old-store.example.com.evil.com/uploads/x.png", lookalike2: "https://notold-store.example.com/uploads/x.png", queryTrick: "https://evil.example/?next=https://old-store.example.com/uploads/x.png" }),
    JSON.stringify({ slides: [{ image: `${OLD_UPLOADS}/hero/s1.png`, link: `${OLD_DOMAIN}/shop` }, { image: "https://external.example.net/hero.png" }] }),
    JSON.stringify({ links: [{ href: `${OLD_DOMAIN}/category/test` }] }),
    encApp(oldPayment, OLD_APP_KEY),
    encApp(oldEmail, OLD_APP_KEY),
    encApp(oldCourier, OLD_APP_KEY),
    encApp(oldStorage, OLD_APP_KEY),
    encApp(oldAi, OLD_APP_KEY),
  ]);

  await conn.query("INSERT INTO TrackingSetting (id, gaApiSecretEncrypted, metaAccessTokenEncrypted, tiktokAccessTokenEncrypted, advancedGtmScriptUrl, updatedAt) VALUES (1, ?, ?, ?, ?, CURRENT_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE gaApiSecretEncrypted=VALUES(gaApiSecretEncrypted), metaAccessTokenEncrypted=VALUES(metaAccessTokenEncrypted), tiktokAccessTokenEncrypted=VALUES(tiktokAccessTokenEncrypted), advancedGtmScriptUrl=VALUES(advancedGtmScriptUrl)", [
    encTracking(TEST_SECRETS.gaSecret, OLD_TRACKING_KEY),
    encTracking(TEST_SECRETS.metaToken, OLD_TRACKING_KEY),
    encTracking(TEST_SECRETS.tiktokToken, OLD_TRACKING_KEY),
    `${OLD_DOMAIN}/gtm.js`,
  ]);

  await conn.query("INSERT INTO User (id, name, email, passwordHash, role, image, createdAt, updatedAt) VALUES (?, 'P4 User', ?, 'hash', 'ADMIN', ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))", [userId, `p4-${uid}@example.invalid`, `${OLD_UPLOADS}/users/u1.png`]);
  await conn.query("INSERT INTO Session (id, userId, token, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))", [`p4s_${uid}`, userId, sessToken]);
  await conn.query("INSERT INTO Category (id, name, slug, image, createdAt) VALUES (?, 'P4 Cat', ?, ?, CURRENT_TIMESTAMP(3))", [catId, `p4-cat-${uid}`, `${OLD_UPLOADS}/cats/c1.png`]);
  await conn.query("INSERT INTO Product (id, categoryId, name, slug, description, price, stock, images, productType, createdAt, updatedAt) VALUES (?, ?, 'P4 Product', ?, 'Desc', 100.00, 5, ?, 'SIMPLE', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))", [prodId, catId, `p4-prod-${uid}`, JSON.stringify([`${OLD_UPLOADS}/products/fixture/deep/product.png`, "http://old-store.example.com/uploads/products/http.png", "https://old-store.example.com.evil.com/uploads/bad.png", "https://cdn.external.test/keep.png"])]);
  await conn.query("INSERT INTO ProductImage (id, productId, url, sortOrder, isFeatured, createdAt) VALUES (?, ?, ?, 0, 1, CURRENT_TIMESTAMP(3))", [imgId, prodId, `${OLD_UPLOADS}/products/fixture/deep/product.png`]);
  await conn.query("INSERT INTO `Order` (id, ipAddress, status, paymentMethod, paymentStatus, subtotal, shippingCharge, totalAmount, shippingDetails, orderItems, customerName, customerPhone, createdAt, updatedAt) VALUES (?, '127.0.0.1', 'PENDING', 'COD', 'UNPAID', 100, 0, 100, '{}', ?, 'P4 Buyer', '01700000099', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))", [orderId, JSON.stringify([{ productId: prodId, name: "P4 Product", qty: 1, price: 100, image: `${OLD_UPLOADS}/products/fixture/deep/product.png` }])]);
  await conn.query("INSERT INTO ActivityLog (id, actorId, actorName, actorEmail, action, entityType, after, createdAt) VALUES (?, ?, 'P4 User', 'p4@example.invalid', 'TEST', 'Audit', ?, CURRENT_TIMESTAMP(3))", [`p4log_${uid}`, userId, JSON.stringify({ note: `${OLD_UPLOADS}/audit-must-stay-untouched.png` })]);

  // Write every referenced local media fixture file so backup passes zero-missing-files check
  const { writeFile } = await import("node:fs/promises");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64");
  const fixtureRelFiles = [
    "brand/logo.png",
    "home/b1.png",
    "home/b2.png",
    "hero/s1.png",
    "users/u1.png",
    "cats/c1.png",
    "products/fixture/deep/product.png",
    "products/http.png",
  ];
  for (const rel of fixtureRelFiles) {
    const full = join(uploadsOld, ...rel.split("/"));
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, png);
  }

  const report = {};

  // U1, U2, U3: URL rewriting tests
  if (["ALL", "U1", "U2", "U3"].includes(check)) {
    // Unit boundary checks for U2
    const ob = normalizeBaseUrl(OLD_UPLOADS);
    const nb = normalizeBaseUrl(NEW_UPLOADS);
    assert.equal(rewriteUrlString("https://old-store.example.com.evil.com/uploads/a.png", ob, nb).changed, false);
    assert.equal(rewriteUrlString("https://notold-store.example.com/uploads/a.png", ob, nb).changed, false);
    assert.equal(rewriteUrlString("https://old-store.example.com/uploads2/a.png", ob, nb).changed, false);
    assert.equal(rewriteUrlString("https://cdn.other.example/uploads/a.png", ob, nb).changed, false);
    assert.equal(rewriteUrlString("http://old-store.example.com/uploads/a.png", ob, nb).value, `${NEW_UPLOADS}/a.png`);

    // Snapshot before dry-run
    const [[beforeDryProd]] = await conn.query("SELECT images FROM Product WHERE id=?", [prodId]);
    const dryRes = await rewriteDatabaseUrls(conn, target.database, { oldBaseUrl: OLD_UPLOADS, newBaseUrl: NEW_UPLOADS, dryRun: true });
    const [[afterDryProd]] = await conn.query("SELECT images FROM Product WHERE id=?", [prodId]);
    assert.deepEqual(afterDryProd, beforeDryProd, "U3: --dry-run must not write");
    assert.ok(dryRes.totalRowsChanged >= 5, `U1: expected >=5 rows in dry-run, got ${dryRes.totalRowsChanged}`);

    // Real rewrite (uploads prefix first, then domain links)
    const run1 = await rewriteDatabaseUrls(conn, target.database, { oldBaseUrl: OLD_UPLOADS, newBaseUrl: NEW_UPLOADS, dryRun: false });
    const run1Domain = await rewriteDatabaseUrls(conn, target.database, { oldBaseUrl: OLD_DOMAIN, newBaseUrl: NEW_DOMAIN, dryRun: false });
    assert.ok(run1.totalRowsChanged >= 5, `U1: expected >=5 rows rewritten, got ${run1.totalRowsChanged}`);

    // Verify look-alikes, external, and ActivityLog untouched
    const [[homeRow]] = await conn.query("SELECT homePageConfig, heroBannerConfig, logoUrl FROM StoreConfig WHERE id='store-config-singleton'");
    const home = typeof homeRow.homePageConfig === "string" ? JSON.parse(homeRow.homePageConfig) : homeRow.homePageConfig;
    assert.equal(home.banner, `${NEW_UPLOADS}/home/b1.png`);
    assert.equal(home.httpBanner, `${NEW_UPLOADS}/home/b2.png`);
    assert.equal(home.external, "https://cdn.other.example/img.png");
    assert.equal(home.lookalike1, "https://old-store.example.com.evil.com/uploads/x.png");
    assert.equal(home.lookalike2, "https://notold-store.example.com/uploads/x.png");
    assert.equal(home.queryTrick, "https://evil.example/?next=https://old-store.example.com/uploads/x.png");
    assert.equal(homeRow.logoUrl, `${NEW_UPLOADS}/brand/logo.png`);
    const [[catRow]] = await conn.query("SELECT image FROM Category WHERE id=?", [catId]);
    assert.equal(catRow.image, `${NEW_UPLOADS}/cats/c1.png`);
    const [[imgRow]] = await conn.query("SELECT url FROM ProductImage WHERE id=?", [imgId]);
    assert.equal(imgRow.url, `${NEW_UPLOADS}/products/fixture/deep/product.png`);
    const [[auditRow]] = await conn.query("SELECT after FROM ActivityLog WHERE id=?", [`p4log_${uid}`]);
    const audit = typeof auditRow.after === "string" ? JSON.parse(auditRow.after) : auditRow.after;
    assert.equal(audit.note, `${OLD_UPLOADS}/audit-must-stay-untouched.png`, "U2: ActivityLog must not be rewritten");

    // Idempotency check (U3)
    const run2 = await rewriteDatabaseUrls(conn, target.database, { oldBaseUrl: OLD_UPLOADS, newBaseUrl: NEW_UPLOADS, dryRun: false });
    const run2Domain = await rewriteDatabaseUrls(conn, target.database, { oldBaseUrl: OLD_DOMAIN, newBaseUrl: NEW_DOMAIN, dryRun: false });
    assert.equal(run2.totalRowsChanged, 0, "U3: second uploads rewrite must change 0 rows");
    assert.equal(run2Domain.totalRowsChanged, 0, "U3: second domain rewrite must change 0 rows");

    report.U1 = { uploadsRowsChanged: run1.totalRowsChanged, domainRowsChanged: run1Domain.totalRowsChanged, columns: Object.keys(run1.columns) };
    report.U2 = { externalUntouched: true, lookalikesUntouched: true, queryTrickUntouched: true, auditLogUntouched: true, trailingBoundaryChecked: true };
    report.U3 = { dryRunNoWrite: true, secondRunRowsChanged: run2.totalRowsChanged + run2Domain.totalRowsChanged };
  }

  // U4: Encrypted secret re-encryption (missing key, wrong key, correct key)
  let discoveredCallbacks = [];
  if (["ALL", "U4", "U6"].includes(check)) {
    const [[scBefore]] = await conn.query("SELECT paymentConfig, emailConfig, courierConfig, storageConfig, aiConfig FROM StoreConfig WHERE id='store-config-singleton'");
    const [[tsBefore]] = await conn.query("SELECT gaApiSecretEncrypted, metaAccessTokenEncrypted, tiktokAccessTokenEncrypted FROM TrackingSetting WHERE id=1");

    // Missing old key must fail cleanly with zero change
    await assert.rejects(() => reencryptDatabaseSecrets(conn, target.database, { oldAppKey: "", newAppKey: NEW_APP_KEY, oldTrackingKey: "", newTrackingKey: NEW_TRACKING_KEY }), /OLD_APP_ENCRYPTION_KEY/);
    // Wrong old app key must fail cleanly with zero change
    await assert.rejects(() => reencryptDatabaseSecrets(conn, target.database, { oldAppKey: WRONG_KEY, newAppKey: NEW_APP_KEY, oldTrackingKey: OLD_TRACKING_KEY, newTrackingKey: NEW_TRACKING_KEY }), /Failed to decrypt StoreConfig/);
    // Wrong old tracking key must fail cleanly with zero change (and StoreConfig must remain untouched!)
    await assert.rejects(() => reencryptDatabaseSecrets(conn, target.database, { oldAppKey: OLD_APP_KEY, newAppKey: NEW_APP_KEY, oldTrackingKey: WRONG_KEY, newTrackingKey: NEW_TRACKING_KEY }), /Failed to decrypt TrackingSetting/);

    const [[scAfterFail]] = await conn.query("SELECT paymentConfig, emailConfig, courierConfig, storageConfig, aiConfig FROM StoreConfig WHERE id='store-config-singleton'");
    const [[tsAfterFail]] = await conn.query("SELECT gaApiSecretEncrypted, metaAccessTokenEncrypted, tiktokAccessTokenEncrypted FROM TrackingSetting WHERE id=1");
    assert.deepEqual(scAfterFail, scBefore, "U4: StoreConfig changed on failed re-encryption");
    assert.deepEqual(tsAfterFail, tsBefore, "U4: TrackingSetting changed on failed re-encryption");

    // Correct keys succeed and decrypt to exact original plaintexts under NEW keys
    const reenc = await reencryptDatabaseSecrets(conn, target.database, { oldAppKey: OLD_APP_KEY, newAppKey: NEW_APP_KEY, oldTrackingKey: OLD_TRACKING_KEY, newTrackingKey: NEW_TRACKING_KEY });
    assert.equal(reenc.counts.storeConfig, 5);
    assert.equal(reenc.counts.trackingSetting, 3);
    discoveredCallbacks = reenc.discoveredCallbacks;

    const [[scNew]] = await conn.query("SELECT paymentConfig, emailConfig, courierConfig, storageConfig, aiConfig FROM StoreConfig WHERE id='store-config-singleton'");
    const [[tsNew]] = await conn.query("SELECT gaApiSecretEncrypted, metaAccessTokenEncrypted, tiktokAccessTokenEncrypted FROM TrackingSetting WHERE id=1");
    assert.equal(decApp(scNew.paymentConfig, NEW_APP_KEY).bkash.password, TEST_SECRETS.bkashPassword);
    assert.equal(decApp(scNew.paymentConfig, NEW_APP_KEY).nagad.privateKey, TEST_SECRETS.nagadPrivate);
    assert.equal(decApp(scNew.paymentConfig, NEW_APP_KEY).sslcommerz.storePassword, TEST_SECRETS.sslPassword);
    assert.equal(decApp(scNew.emailConfig, NEW_APP_KEY).password, TEST_SECRETS.smtpPassword);
    assert.equal(decApp(scNew.courierConfig, NEW_APP_KEY).steadfast.secretKey, TEST_SECRETS.courierSecret);
    assert.equal(decApp(scNew.aiConfig, NEW_APP_KEY).apiKey, TEST_SECRETS.aiApiKey);
    assert.equal(decTracking(tsNew.gaApiSecretEncrypted, NEW_TRACKING_KEY), TEST_SECRETS.gaSecret);
    assert.equal(decTracking(tsNew.metaAccessTokenEncrypted, NEW_TRACKING_KEY), TEST_SECRETS.metaToken);
    assert.equal(decTracking(tsNew.tiktokAccessTokenEncrypted, NEW_TRACKING_KEY), TEST_SECRETS.tiktokToken);

    assert.equal(containsAnySecret(JSON.stringify(reenc)), 0, "G1: reencrypt return value leaked a secret");
    report.U4 = { missingKeyRefused: true, wrongAppKeyRefused: true, wrongTrackingKeyRefused: true, dbUnchangedOnFailure: true, storeConfigReencrypted: reenc.counts.storeConfig, trackingReencrypted: reenc.counts.trackingSetting };
  }

  // U5: End-to-end restore CLI with domain/path rewrite, old encryption keys, session invalidation, checklist, HTTP 200 image
  if (["ALL", "U5", "U6"].includes(check)) {
    const u4Ran = ["ALL", "U4", "U6"].includes(check);
    const urlsRewritten = ["ALL", "U1", "U2", "U3"].includes(check);
    const archiveAppKey = u4Ran ? NEW_APP_KEY : OLD_APP_KEY;
    const archiveTrackingKey = u4Ran ? NEW_TRACKING_KEY : OLD_TRACKING_KEY;
    const sourceUploadsBase = urlsRewritten ? NEW_UPLOADS : OLD_UPLOADS;

    // Re-seed clean storageConfig pointing to uploadsOld for backup
    const backupEnv = { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: uploadsOld, APP_ENCRYPTION_KEY: archiveAppKey, SETTINGS_ENC_KEY: archiveTrackingKey };
    await conn.query("UPDATE StoreConfig SET storageConfig=? WHERE id='store-config-singleton'", [encApp({ provider: "local", folderPath: uploadsOld, publicBaseUrl: sourceUploadsBase }, archiveAppKey)]);
    // Remove ActivityLog dummy URL so backup doesn't flag an audit-log string as a missing media file
    await conn.query("DELETE FROM ActivityLog WHERE id=?", [`p4log_${uid}`]);
    const bk = await runNode([join(ROOT, "scripts", "create-backup.mjs"), `--confirm-db=${target.database}`, "--out", tempRoot, `--database=${target.database}`], backupEnv);
    capturedLogs += `${bk.stdout}\n${bk.stderr}\n`;
    assert.equal(bk.code, 0, `U5 backup failed: ${bk.stderr}`);
    const bkEv = lastJson(bk.stdout);

    // Local port for U5 HTTP 200 check
    const portProbe = createServer();
    await new Promise((r, j) => { portProbe.once("error", j); portProbe.listen(0, "127.0.0.1", r); });
    const port = portProbe.address().port;
    await new Promise(r => portProbe.close(r));
    const localBase = `http://127.0.0.1:${port}`;
    const newPublicBase = `${localBase}/uploads`;

    // Simulate a destination server whose existing DB is encrypted with its own keys (restoreAppKey/restoreTrackingKey)
    const restoreAppKey = randomBytes(24).toString("hex");
    const restoreTrackingKey = randomBytes(24).toString("hex");
    await reencryptDatabaseSecrets(conn, target.database, {
      oldAppKey: archiveAppKey,
      newAppKey: restoreAppKey,
      oldTrackingKey: archiveTrackingKey,
      newTrackingKey: restoreTrackingKey,
    });

    // Wrong old key via CLI must fail cleanly before touching DB
    const badRestore = await runNode([
      join(ROOT, "scripts", "restore-backup.mjs"),
      "--archive", bkEv.archive,
      `--confirm-db=${target.database}`,
      "--storage-dest=local",
      "--files-dest", uploadsNew,
      "--public-base-url", newPublicBase,
      "--old-base-url", sourceUploadsBase,
      "--on-conflict=overwrite",
    ], { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: uploadsNew, RESTORE_ALLOWED_ROOTS: tempRoot, APP_ENCRYPTION_KEY: restoreAppKey, SETTINGS_ENC_KEY: restoreTrackingKey, OLD_APP_ENCRYPTION_KEY: WRONG_KEY, OLD_SETTINGS_ENC_KEY: archiveTrackingKey });
    capturedLogs += `${badRestore.stdout}\n${badRestore.stderr}\n`;
    assert.notEqual(badRestore.code, 0, "U4 CLI: wrong OLD_APP_ENCRYPTION_KEY must fail restore");

    // Successful restore with valid OLD keys + domain/path rewrite
    const okRestore = await runNode([
      join(ROOT, "scripts", "restore-backup.mjs"),
      "--archive", bkEv.archive,
      `--confirm-db=${target.database}`,
      "--storage-dest=local",
      "--files-dest", uploadsNew,
      "--public-base-url", newPublicBase,
      "--old-base-url", sourceUploadsBase,
      "--on-conflict=overwrite",
      "--vapid-changed",
    ], { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: uploadsNew, RESTORE_ALLOWED_ROOTS: tempRoot, APP_ENCRYPTION_KEY: restoreAppKey, SETTINGS_ENC_KEY: restoreTrackingKey, OLD_APP_ENCRYPTION_KEY: archiveAppKey, OLD_SETTINGS_ENC_KEY: archiveTrackingKey });
    capturedLogs += `${okRestore.stdout}\n${okRestore.stderr}\n`;
    assert.equal(okRestore.code, 0, `U5 restore failed: ${okRestore.stderr}\n${okRestore.stdout.slice(-600)}`);
    const okEv = lastJson(okRestore.stdout);
    if (okEv.preRestoreBackup) await rm(okEv.preRestoreBackup, { force: true }).catch(() => {});
    checklistPath = okEv.checklistPath;

    // Verify U6: old session invalidated + checklist contains callback URLs + VAPID warning
    const [[sessRow]] = await conn.query("SELECT expiresAt < UTC_TIMESTAMP() AS expired FROM Session WHERE token=?", [sessToken]);
    assert.equal(Number(sessRow?.expired), 1, "U6: old session must be invalidated");
    assert.ok(checklistPath, "U6: post-restore checklist path missing");
    const checklistText = await readFile(checklistPath, "utf8");
    assert.match(checklistText, /bkash/i);
    assert.match(checklistText, /nagad/i);
    assert.match(checklistText, /sslcommerz/i);
    assert.match(checklistText, /VAPID/i);
    assert.equal(containsAnySecret(checklistText), 0, "G1: checklist leaked a secret");

    // Verify U5: boot app with new keys and fetch rewritten image URL
    const tsxCli = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
    appProc = spawn(process.execPath, [tsxCli, "server.js", "--dev"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: uploadsNew, APP_ENCRYPTION_KEY: restoreAppKey, SETTINGS_ENC_KEY: restoreTrackingKey, PORT: String(port), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
    const deadline = Date.now() + 60_000;
    let healthy = false;
    while (Date.now() < deadline) {
      try { const r = await fetch(`${localBase}/api/store/status`); if (r.status === 200) { healthy = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 250));
    }
    assert.equal(healthy, true, "U5: restored app did not boot");
    const [[rewrittenImg]] = await conn.query("SELECT url FROM ProductImage WHERE id=?", [imgId]);
    assert.equal(rewrittenImg.url, `${newPublicBase}/products/fixture/deep/product.png`, "U5: ProductImage URL not rewritten to new localBase");
    const imgResp = await fetch(rewrittenImg.url);
    assert.equal(imgResp.status, 200, `U5: rewritten image URL returned ${imgResp.status}`);

    report.U5 = { rewrittenUrl: rewrittenImg.url, httpStatus: imgResp.status, cliWrongKeyRefused: true, cliReencrypted: okEv.secretsReencrypted };
    report.U6 = { sessionInvalidated: true, checklistGenerated: true, hasPaymentCallbacks: true, hasVapidWarning: true };
  }

  // G1: secret scan across all captured outputs and checklist
  const secretHits = containsAnySecret(capturedLogs);
  assert.equal(secretHits, 0, `G1: found ${secretHits} secret leak(s) in Phase 4 logs`);
  report.G1 = { secretCandidatesChecked: ALL_PLAINTEXTS.length, matches: 0 };

  console.log(JSON.stringify({ status: "PASS", check, database: target.database, ...report }, null, 2));
} finally {
  if (appProc && appProc.exitCode === null) appProc.kill("SIGTERM");
  if (checklistPath) await rm(checklistPath, { force: true }).catch(() => {});
  if (conn) {
    const [dbs] = await conn.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA").catch(() => [[]]);
    for (const r of dbs) if (!schemasBefore.has(r.name) && /^restore_(?:stage|old)_\d+_\d+$/.test(r.name)) await conn.query(`DROP DATABASE IF EXISTS \`${r.name}\``).catch(() => {});
    await conn.end();
  }
  await rm(tempRoot, { recursive: true, force: true });
}
