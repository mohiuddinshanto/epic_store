import "dotenv/config";
import mysql from "mysql2/promise";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyBackupArchive } from "./lib/backup-archive.mjs";

const database = process.env.RESTORE_TEST_DATABASE;
const filesRoot = process.env.RESTORE_TEST_FILES;
const archivePath = process.env.RESTORE_TEST_ARCHIVE;
if (!database?.endsWith("_test") || !filesRoot || !archivePath) throw new Error("Set RESTORE_TEST_DATABASE to a _test database, RESTORE_TEST_FILES to its restored file root, and RESTORE_TEST_ARCHIVE to the source archive");
const archive = await verifyBackupArchive(archivePath);
const url = new URL(process.env.DATABASE_URL ?? "");
url.pathname = `/${database}`;
const connection = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database, charset: "utf8mb4", timezone: "Z", dateStrings: true });
try {
  const [users] = await connection.query("SELECT id,name,email,image,createdAt FROM User WHERE email LIKE 'backup-%@example.invalid'");
  if (users.length !== 1 || users[0].image !== null || String(users[0].createdAt) !== "2020-01-02 03:04:05.000") throw new Error(`Restored user fixture values did not match: ${JSON.stringify(users)}`);
  if (!/[\u0980-\u09ff]/u.test(users[0].name)) throw new Error("Restored user name is not Bangla text");
  const [orders] = await connection.query("SELECT id,customerName,shippingDetails,orderItems,createdAt FROM `Order` WHERE customerPhone='01800000001'");
  if (orders.length !== 1 || orders[0].customerName !== users[0].name || String(orders[0].createdAt) !== "2020-01-05 06:07:08.000") throw new Error("Restored order scalar/date values did not match");
  const shipping = typeof orders[0].shippingDetails === "string" ? JSON.parse(orders[0].shippingDetails) : orders[0].shippingDetails;
  const items = typeof orders[0].orderItems === "string" ? JSON.parse(orders[0].orderItems) : orders[0].orderItems;
  if (!/[\u0980-\u09ff]/u.test(shipping.address) || shipping.optional !== null || !Array.isArray(items) || items.length !== 1 || items[0].qty !== 2) throw new Error("Restored JSON and NULL values did not match");
  const [[token]] = await connection.query("SELECT token FROM OrderSearchToken WHERE orderId=? AND token='n:bangla-fixture'", [orders[0].id]);
  const [[category]] = await connection.query("SELECT COUNT(*) AS n FROM OrderCategory WHERE orderId=?", [orders[0].id]);
  if (!token || Number(category.n) !== 1) throw new Error("Restored search token or relation row did not match");
  const [binaryTables] = await connection.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME LIKE 'BackupBinaryFixture%'", [database]);
  if (binaryTables.length !== 1) throw new Error("Binary fixture table missing");
  const [[binary]] = await connection.query(`SELECT HEX(fixed) fixed,HEX(variable) variable,HEX(payload) payload FROM \`${binaryTables[0].name}\``);
  if (binary.fixed !== "00FF4261" || binary.variable !== "80007F" || binary.payload !== "0001FEFF") throw new Error("Restored binary values did not match");
  const [foreignKeys] = await connection.query("SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=? AND REFERENCED_TABLE_NAME IS NOT NULL", [database]);
  let fkChecks = 0;
  for (const fk of foreignKeys) {
    const [[missing]] = await connection.query(`SELECT COUNT(*) AS n FROM \`${fk.TABLE_NAME}\` child LEFT JOIN \`${fk.REFERENCED_TABLE_NAME}\` parent ON child.\`${fk.COLUMN_NAME}\`=parent.\`${fk.REFERENCED_COLUMN_NAME}\` WHERE child.\`${fk.COLUMN_NAME}\` IS NOT NULL AND parent.\`${fk.REFERENCED_COLUMN_NAME}\` IS NULL`);
    fkChecks += Number(missing.n);
  }
  if (fkChecks !== 0) throw new Error(`Foreign-key orphan check found ${fkChecks} rows`);
  const expectedFiles = ["products/fixture/deep/product.png", "banners/home/desktop/hero.png", "categories/featured/icons/category.svg"];
  for (const path of expectedFiles) {
    const actual = await readFile(join(filesRoot, path));
    const archiveEntry = Object.keys(archive.checksumEntries).find(name => name.startsWith("storage/local/") && name.endsWith(`/${path}`));
    if (!archiveEntry || createHash("sha256").update(actual).digest("hex") !== archive.checksumEntries[archiveEntry].sha256) throw new Error(`Restored media checksum mismatch for ${path}`);
  }
  console.log(JSON.stringify({ status: "PASS", database, userFields: ["name", "image=NULL", "createdAt"], jsonFields: ["shippingDetails", "orderItems"], binaryColumns: ["fixed", "variable", "payload"], searchToken: token.token, relationRows: Number(category.n), foreignKeyReferencesChecked: foreignKeys.length, orphanRows: fkChecks, files: expectedFiles.length }, null, 2));
} finally { await connection.end(); }
