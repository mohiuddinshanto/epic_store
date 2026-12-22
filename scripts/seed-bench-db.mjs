import "dotenv/config";
import { createHash, randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { createCipheriv, randomBytes } from "node:crypto";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";
import { spawnSync } from "node:child_process";

// Fast bulk seeder for disposable benchmark databases (100,000 orders + OrderSearchToken rows)
// SQL compatible with both MariaDB 10.4 and MySQL 8 (no JSON_TABLE).

const args = process.argv.slice(2);
const orderCount = Number(args.find(a => a.startsWith("--orders="))?.slice("--orders=".length) || 100_000);
const rawUrl = process.env.DATABASE_URL || "";
const url = new URL(rawUrl);
const dbName = args.find(a => a.startsWith("--confirm-db="))?.slice("--confirm-db=".length) || "";
if (!dbName) throw new Error("Usage: node scripts/seed-bench-db.mjs --confirm-db=<name ending _bench or _test> [--orders=100000]");
url.pathname = `/${dbName}`;
const target = requireConfirmedDatabase(url.toString(), args, ["_bench", "_test"]);
assertDisposableTestDatabase(target.url.toString());

const started = Date.now();
// Deploy schema first
const deploy = spawnSync(process.execPath, ["scripts/guarded-prisma-migrate-deploy.mjs", `--confirm-db=${target.database}`], {
  env: { ...process.env, DATABASE_URL: target.url.toString() },
  stdio: "inherit",
});
if (deploy.status !== 0) throw new Error(`Schema deploy failed for ${target.database}`);

const conn = await mysql.createConnection({
  host: target.url.hostname,
  port: Number(target.url.port || 3306),
  user: decodeURIComponent(target.url.username),
  password: decodeURIComponent(target.url.password),
  database: target.database,
  charset: "utf8mb4",
});

function nameTokens(name) {
  const norm = name.toLowerCase().trim();
  const out = new Set();
  for (let i = 0; i <= norm.length - 3; i += 1) {
    const gram = norm.slice(i, i + 3);
    if (gram.trim().length >= 2) out.add(`n:${gram}`);
  }
  return out;
}

try {
  const [[existing]] = await conn.query("SELECT COUNT(*) AS n FROM `Order`");
  if (Number(existing.n) >= orderCount) {
    console.log(JSON.stringify({ status: "OK", database: target.database, action: "already-seeded", orders: Number(existing.n) }));
    process.exit(0);
  }
  if (Number(existing.n) > 0) {
    throw new Error(`${target.database} already has ${existing.n} orders; drop it first to reseed cleanly`);
  }

  // Seed minimal StoreConfig, Admin User, Category, Product
  const keyText = process.env.APP_ENCRYPTION_KEY;
  if (!keyText || keyText.length < 32) throw new Error("APP_ENCRYPTION_KEY required");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyText.slice(0, 32)), iv);
  const storageJson = JSON.stringify({ provider: "local", folderPath: `${process.cwd()}/public/uploads/products`, publicBaseUrl: "http://127.0.0.1:3100/uploads" });
  const body = Buffer.concat([cipher.update(storageJson, "utf8"), cipher.final()]);
  const encryptedStorage = JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${body.toString("base64")}` });
  await conn.query("INSERT IGNORE INTO StoreConfig (id, storeName, isOnboarded, storageConfig, updatedAt) VALUES ('store-config-singleton', 'Benchmark Store', TRUE, ?, CURRENT_TIMESTAMP(3))", [encryptedStorage]);
  await conn.query("INSERT IGNORE INTO User (id, name, email, passwordHash, role, createdAt, updatedAt) VALUES ('bench-admin', 'Benchmark Admin', 'bench-admin@example.invalid', 'not-a-real-hash', 'ADMIN', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))");
  await conn.query("INSERT IGNORE INTO Category (id, name, slug, createdAt) VALUES ('bench-category', 'Benchmark Category', 'benchmark-category', CURRENT_TIMESTAMP(3))");
  await conn.query("INSERT IGNORE INTO Product (id, categoryId, name, slug, description, price, stock, images, productType, createdAt, updatedAt) VALUES ('bench-product', 'bench-category', 'Benchmark Product', 'benchmark-product', 'Bench', 500.00, 1000, '[]', 'SIMPLE', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))");

  const sources = ["Facebook", "Google", "Instagram", "TikTok", "Direct", "WhatsApp"];
  const statuses = ["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED"];
  const payments = ["UNPAID", "PAID", "FAILED", "REFUNDED"];
  const batchSize = 2000;
  const epoch = Date.now();
  await conn.query("SET FOREIGN_KEY_CHECKS=0");
  await conn.query("SET UNIQUE_CHECKS=0");

  let totalTokens = 0;
  for (let start = 0; start < orderCount; start += batchSize) {
    const end = Math.min(orderCount, start + batchSize);
    const orderRows = [];
    const tokenRows = [];
    const catRows = [];
    for (let n = start; n < end; n += 1) {
      const customerKey = Math.floor(n / 10);
      const phone = `01${String(100_000_000 + customerKey)}`;
      const name = `Customer ${String(customerKey).padStart(6, "0")}`;
      const source = sources[n % sources.length];
      const status = statuses[(n * 7) % statuses.length];
      const paymentStatus = payments[(n * 5) % payments.length];
      const createdAt = new Date(epoch - ((n * 7919) % (5 * 365)) * 86400000 - (n % 86400) * 1000);
      const amount = Number((250 + (n % 25_000) / 100).toFixed(2));
      const id = `bench_${String(n).padStart(6, "0")}`;
      const shipping = JSON.stringify({ name, phone, address: "Benchmark Road", district: "Dhaka", division: "Dhaka" });
      const items = JSON.stringify([{ productId: "bench-product", name: `Product ${n % 20}`, qty: 1 + (n % 4), price: amount, categoryId: "bench-category" }]);
      orderRows.push([id, "127.0.0.1", status, "COD", paymentStatus, amount, 0, amount, shipping, items, source, "Paid", `Campaign ${n % 12}`, name, phone, createdAt, createdAt]);
      catRows.push([id, "bench-category"]);
      const toks = nameTokens(name);
      toks.add(`p:${phone.slice(-4)}`);
      for (const tok of toks) {
        tokenRows.push([`bt_${n}_${createHash("md5").update(tok).digest("hex").slice(0, 8)}`, id, tok]);
      }
    }
    await conn.query(
      "INSERT INTO `Order` (id, ipAddress, status, paymentMethod, paymentStatus, subtotal, shippingCharge, totalAmount, shippingDetails, orderItems, source, medium, campaign, customerName, customerPhone, createdAt, updatedAt) VALUES ?",
      [orderRows]
    );
    await conn.query("INSERT IGNORE INTO OrderCategory (orderId, categoryId) VALUES ?", [catRows]);
    for (let t = 0; t < tokenRows.length; t += 5000) {
      await conn.query("INSERT IGNORE INTO OrderSearchToken (id, orderId, token) VALUES ?", [tokenRows.slice(t, t + 5000)]);
    }
    totalTokens += tokenRows.length;
    if (end % 20_000 === 0 || end === orderCount) {
      console.log(`[seed-bench] ${end}/${orderCount} orders (${totalTokens} tokens) in ${Math.round((Date.now() - started) / 1000)}s`);
    }
  }
  await conn.query("SET UNIQUE_CHECKS=1");
  await conn.query("SET FOREIGN_KEY_CHECKS=1");
  const [[finalOrders]] = await conn.query("SELECT COUNT(*) AS n FROM `Order`");
  const [[finalTokens]] = await conn.query("SELECT COUNT(*) AS n FROM OrderSearchToken");
  console.log(JSON.stringify({ status: "PASS", database: target.database, orders: Number(finalOrders.n), searchTokens: Number(finalTokens.n), durationMs: Date.now() - started }));
} finally {
  await conn.end();
}
