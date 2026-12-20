import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { PrismaClient } from "@prisma/client";
import { config as loadEnv } from "dotenv";
import app from "../api/server";
import { orderSearchTokens } from "../api/order-search";

loadEnv();
const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
const databaseName = decodeURIComponent(databaseUrl.pathname.slice(1));
if (!databaseName.endsWith("_test")) throw new Error("Refusing benchmark: DATABASE_URL database name must end with _test");
const prisma = new PrismaClient();
const fakePrefix = "benchscale_";
const batchSize = 1000;
let server: ReturnType<typeof app.listen> | undefined;
let sessionToken: string | undefined;
let shouldCleanupFakeOrders = false;

async function removeFakeData() {
  const result = await prisma.order.deleteMany({ where: { id: { startsWith: fakePrefix } } });
  console.log(`[benchmark] removed ${result.count} fake order(s)`);
}

async function timed(name: string, url: string) {
  const start = performance.now();
  const response = await fetch(url, { headers: { Authorization: `Bearer ${sessionToken}` } });
  const body = await response.text();
  const elapsedMs = Math.round(performance.now() - start);
  if (!response.ok) throw new Error(`${name} returned ${response.status}: ${body.slice(0, 300)}`);
  return { name, elapsedMs, status: response.status, responseBytes: Buffer.byteLength(body) };
}

async function timedTrend(days: number) {
  const end = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }) + "T00:00:00+06:00");
  end.setDate(end.getDate() + 1);
  const start = new Date(end.getTime() - days * 86400000);
  const before = performance.now();
  await prisma.$queryRaw`SELECT DATE(DATE_ADD(o.createdAt, INTERVAL 6 HOUR)) AS day, SUM(o.totalAmount) AS gross, SUM(CASE WHEN o.paymentStatus = 'PAID' THEN o.totalAmount ELSE 0 END) AS paid FROM \`Order\` o WHERE o.deletedAt IS NULL AND o.createdAt >= ${start} AND o.createdAt < ${end} GROUP BY DATE(DATE_ADD(o.createdAt, INTERVAL 6 HOUR)) ORDER BY day ASC`;
  return { name: `Sales trend (${days} days)`, elapsedMs: Math.round(performance.now() - before) };
}

async function main() {
try {
  if (process.argv.includes("--cleanup")) {
    shouldCleanupFakeOrders = true;
    await removeFakeData();
    return;
  }
  const collision = await prisma.order.count({ where: { id: { startsWith: fakePrefix } } });
  assert.equal(collision, 0, "Remove any previous benchmark rows before starting");
  shouldCleanupFakeOrders = true;
  const admin = await prisma.user.findFirst({ where: { role: "ADMIN" }, select: { id: true } });
  if (!admin) throw new Error("Test copy needs an existing ADMIN account to benchmark staff-protected APIs");
  sessionToken = `benchmark-${randomUUID()}`;
  await prisma.session.create({ data: { userId: admin.id, token: sessionToken, expiresAt: new Date(Date.now() + 60 * 60_000) } });

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not start benchmark API server");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const smokeOnly = process.argv.includes("--smoke-only");
  if (!smokeOnly) console.log(`[benchmark] inserting 100,000 fake orders into ${databaseName}`);

  const sources = ["Facebook", "Google", "Instagram", "TikTok", "Direct", "WhatsApp"];
  const statuses = ["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED"] as const;
  const payments = ["UNPAID", "PAID", "FAILED", "REFUNDED"] as const;
  const epoch = Date.now();
  if (!smokeOnly) for (let batch = 0; batch < 100; batch++) {
    const orders = Array.from({ length: batchSize }, (_, offset) => {
      const n = batch * batchSize + offset;
      const customerKey = Math.floor(n / 10);
      const digits = String(100_000_000 + customerKey);
      const phone = `01${digits}`;
      const name = `Benchmark Customer ${String(customerKey).padStart(6, "0")}`;
      const source = sources[n % sources.length];
      const status = statuses[(n * 7) % statuses.length];
      const paymentStatus = payments[(n * 5) % payments.length];
      const createdAt = new Date(epoch - ((n * 7919) % (5 * 365)) * 86400000 - (n % 86400) * 1000);
      const amount = 250 + (n % 25_000) / 100;
      const id = `${fakePrefix}${String(n).padStart(6, "0")}`;
      const shippingDetails = { name, phone, address: "Benchmark Road", district: "Dhaka", division: "Dhaka", _source: { version: 1, source, medium: "Paid", campaign: `Campaign ${n % 12}`, ad: "Feed creative", placement: "feed", clickIdType: null, clickIdValue: null } };
      const orderItems = [{ productId: "bench-product", name: `Benchmark Product ${n % 20}`, qty: 1 + (n % 4), price: amount, categoryId: "bench-category" }];
      return { id, ipAddress: "127.0.0.1", status, paymentMethod: "COD", paymentStatus, subtotal: amount, shippingCharge: 0, totalAmount: amount, shippingDetails, orderItems, source, medium: "Paid", campaign: `Campaign ${n % 12}`, adContent: "Feed creative", placement: "feed", customerName: name, customerPhone: phone, createdAt, updatedAt: createdAt };
    });
    await prisma.order.createMany({ data: orders });
    const tokens: { id: string; orderId: string; token: string }[] = [];
    for (const order of orders) for (const token of orderSearchTokens(order.customerName, order.customerPhone)) tokens.push({ id: randomUUID(), orderId: order.id, token });
    for (let offset = 0; offset < tokens.length; offset += 5000) await prisma.orderSearchToken.createMany({ data: tokens.slice(offset, offset + 5000), skipDuplicates: true });
    console.log(`[benchmark] inserted ${(batch + 1) * batchSize} orders`);
  }

  const today = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }));
  const to = today.toLocaleDateString("en-CA");
  const from = new Date(today.getTime() - 29 * 86400000).toLocaleDateString("en-CA");
  const results = [];
  results.push(await timed("Dashboard (7 days)", `${baseUrl}/api/admin/dashboard?days=7&preset=7days`));
  results.push(await timed("Orders page 1 (plain)", `${baseUrl}/api/admin/orders?page=1&limit=20`));
  results.push(await timed("Orders page 1 (status)", `${baseUrl}/api/admin/orders?page=1&limit=20&status=DELIVERED`));
  results.push(await timed("Orders page 1 (source)", `${baseUrl}/api/admin/orders?page=1&limit=20&source=Facebook`));
  results.push(await timed("Orders page 1 (name middle fragment)", `${baseUrl}/api/admin/orders?page=1&limit=20&q=mark`));
  results.push(await timed("Orders page 1 (phone last four)", `${baseUrl}/api/admin/orders?page=1&limit=20&q=0000`));
  results.push(await timed("Orders by source (30 days)", `${baseUrl}/api/admin/reports/orders-by-source?from=${from}&to=${to}`));
  results.push(await timedTrend(7));
  results.push(await timedTrend(30));
  let slowQueryPlans: unknown[] = [];
  if (results.some((result) => result.elapsedMs > 1000)) {
    const [orderListPlan, sourceReportPlan, trendPlan] = await Promise.all([
      prisma.$queryRaw`EXPLAIN SELECT id FROM \`Order\` WHERE deletedAt IS NULL ORDER BY createdAt DESC, id DESC LIMIT 20`,
      prisma.$queryRaw`EXPLAIN SELECT source, status, COUNT(*), SUM(totalAmount) FROM \`Order\` WHERE deletedAt IS NULL AND createdAt >= NOW() - INTERVAL 30 DAY AND createdAt < NOW() GROUP BY source, status`,
      prisma.$queryRaw`EXPLAIN SELECT DATE(DATE_ADD(createdAt, INTERVAL 6 HOUR)), SUM(totalAmount) FROM \`Order\` WHERE deletedAt IS NULL AND createdAt >= NOW() - INTERVAL 30 DAY AND createdAt < NOW() GROUP BY DATE(DATE_ADD(createdAt, INTERVAL 6 HOUR))`,
    ]);
    slowQueryPlans = [orderListPlan, sourceReportPlan, trendPlan];
  }
  console.log(JSON.stringify({ benchmarkDatabase: databaseName, fakeOrders: smokeOnly ? 0 : 100000, results, slowQueryPlans }, (_key, value) => typeof value === 'bigint' ? value.toString() : value, 2));
} finally {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  if (sessionToken) await prisma.session.deleteMany({ where: { token: sessionToken } }).catch((error) => console.error(`[benchmark cleanup] session cleanup failed: ${String(error)}`));
  if (shouldCleanupFakeOrders) await removeFakeData().catch((error) => console.error(`[benchmark cleanup] fake row cleanup failed: ${String(error)}`));
  await prisma.$disconnect().catch(() => {});
}
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
