import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { PrismaClient } from "@prisma/client";
import { config as loadEnv } from "dotenv";
import app from "../api/server";
import { orderSearchTokens } from "../api/order-search";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

loadEnv();
const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
const databaseName = decodeURIComponent(databaseUrl.pathname.slice(1));
requireConfirmedDatabase(databaseUrl.toString(), process.argv, ["_test", "_bench"]);
const prisma = new PrismaClient();
const fakePrefix = "benchscale_";
const batchSize = 1000;
let server: ReturnType<typeof app.listen> | undefined;
let sessionToken: string | undefined;
let staffSessionToken: string | undefined;
let staffUserRestore: { id: string; role: "ADMIN" | "STAFF" | "CUSTOMER"; staffType: "ORDER_MANAGER" | "PRODUCT_MANAGER" | null; allowedCategories: unknown } | undefined;
let shouldCleanupFakeOrders = false;

async function removeFakeData() {
  const result = await prisma.order.deleteMany({ where: { id: { startsWith: fakePrefix } } });
  console.log(`[benchmark] removed ${result.count} fake order(s)`);
}

async function timed(name: string, url: string, authToken = sessionToken) {
  if (process.env.ORDER_SCALE_QUERY_PROFILE === "1") console.log(`[profile:start] ${name}`);
  const start = performance.now();
  const response = await fetch(url, { headers: { Authorization: `Bearer ${authToken}` } });
  const body = await response.text();
  const elapsedMs = Math.round(performance.now() - start);
  if (process.env.ORDER_SCALE_QUERY_PROFILE === "1") console.log(`[profile:end] ${name} ${elapsedMs}ms`);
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

async function timedStaffCategoryFilter() {
  const start = performance.now();
  const count = await prisma.order.count({ where: { deletedAt: null, orderCategories: { some: { categoryId: "c1" } } } });
  return { name: "Staff category permission filter", elapsedMs: Math.round(performance.now() - start), matchingOrders: count };
}

async function main() {
try {
  const seeded = process.argv.includes("--seeded");
  if (process.argv.includes("--cleanup")) {
    shouldCleanupFakeOrders = true;
    await removeFakeData();
    return;
  }
  if (!seeded) {
    const collision = await prisma.order.count({ where: { id: { startsWith: fakePrefix } } });
    assert.equal(collision, 0, "Remove any previous benchmark rows before starting");
    shouldCleanupFakeOrders = true;
  }
  const admin = await prisma.user.findFirst({ where: { role: "ADMIN" }, select: { id: true, role: true, staffType: true, allowedCategories: true } });
  if (!admin) throw new Error("Test copy needs an existing ADMIN account to benchmark staff-protected APIs");
  sessionToken = `benchmark-${randomUUID()}`;
  await prisma.session.create({ data: { userId: admin.id, token: sessionToken, expiresAt: new Date(Date.now() + 60 * 60_000) } });

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not start benchmark API server");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const smokeOnly = process.argv.includes("--smoke-only");
  if (!smokeOnly && !seeded) console.log(`[benchmark] inserting 100,000 fake orders into ${databaseName}`);

  const sources = ["Facebook", "Google", "Instagram", "TikTok", "Direct", "WhatsApp"];
  const statuses = ["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED"] as const;
  const payments = ["UNPAID", "PAID", "FAILED", "REFUNDED"] as const;
  const epoch = Date.now();
  if (!smokeOnly && !seeded) for (let batch = 0; batch < 100; batch++) {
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
  results.push(await timed("Dashboard (7 days, cold)", `${baseUrl}/api/admin/dashboard?days=7&preset=7days`));
  results.push(await timed("Dashboard (7 days, cached)", `${baseUrl}/api/admin/dashboard?days=7&preset=7days`));
  results.push(await timed("Dashboard insights (lazy)", `${baseUrl}/api/admin/dashboard/insights`));
  results.push(await timed("Orders page 1 (plain)", `${baseUrl}/api/admin/orders?page=1&limit=20`));
  results.push(await timed("Orders page 50 (plain)", `${baseUrl}/api/admin/orders?page=50&limit=20`));
  results.push(await timed("Orders page 1 (status)", `${baseUrl}/api/admin/orders?page=1&limit=20&status=DELIVERED`));
  results.push(await timed("Orders page 1 (source)", `${baseUrl}/api/admin/orders?page=1&limit=20&source=Facebook`));
  results.push(await timed("Orders page 1 (date range)", `${baseUrl}/api/admin/orders?page=1&limit=20&from=${from}&to=${to}`));
  results.push(await timed("Orders page 1 (name middle fragment)", `${baseUrl}/api/admin/orders?page=1&limit=20&q=ami`));
  results.push(await timed("Orders page 1 (phone last four)", `${baseUrl}/api/admin/orders?page=1&limit=20&q=0000`));
  const orderId = (await prisma.order.findFirst({ where: { deletedAt: null }, orderBy: { createdAt: "desc" }, select: { id: true } }))?.id ?? "benchscale_";
  results.push(await timed("Orders page 1 (order ID prefix)", `${baseUrl}/api/admin/orders?page=1&limit=20&q=${encodeURIComponent(orderId.slice(0, 8))}`));
  results.push(await timed("Orders by source (30 days)", `${baseUrl}/api/admin/reports/orders-by-source?from=${from}&to=${to}`));
  results.push(await timedTrend(7));
  results.push(await timedTrend(30));
  results.push(await timedStaffCategoryFilter());
  staffUserRestore = admin;
  await prisma.user.update({ where: { id: admin.id }, data: { role: "STAFF", staffType: "ORDER_MANAGER", allowedCategories: ["c1"] } });
  staffSessionToken = `benchmark-staff-${randomUUID()}`;
  await prisma.session.create({ data: { userId: admin.id, token: staffSessionToken, expiresAt: new Date(Date.now() + 60 * 60_000) } });
  results.push(await timed("Dashboard (staff category scope)", `${baseUrl}/api/admin/dashboard?date=2026-12-17&preset=date`, staffSessionToken));
  await prisma.user.update({ where: { id: admin.id }, data: { role: staffUserRestore.role, staffType: staffUserRestore.staffType, allowedCategories: staffUserRestore.allowedCategories as never } });
  await prisma.session.deleteMany({ where: { token: staffSessionToken } });
  staffUserRestore = undefined; staffSessionToken = undefined;
  let slowQueryPlans: unknown[] = [];
  if (results.some((result) => result.elapsedMs > 200)) {
    const [orderListPlan, statusListPlan, sourceListPlan, dateListPlan, dashboardSummaryPlan, nameSearchPlan, phoneSearchPlan, staffCategoryPlan, sourceReportPlan, trendPlan] = await Promise.all([
      prisma.$queryRaw`EXPLAIN SELECT id FROM \`Order\` WHERE deletedAt IS NULL ORDER BY createdAt DESC, id DESC LIMIT 20`,
      prisma.$queryRaw`EXPLAIN SELECT id FROM \`Order\` WHERE deletedAt IS NULL AND status = 'DELIVERED' ORDER BY createdAt DESC LIMIT 20`,
      prisma.$queryRaw`EXPLAIN SELECT id FROM \`Order\` WHERE deletedAt IS NULL AND source = 'Facebook' ORDER BY createdAt DESC LIMIT 20`,
      prisma.$queryRaw`EXPLAIN SELECT id FROM \`Order\` WHERE deletedAt IS NULL AND createdAt >= ${new Date(`${from}T00:00:00+06:00`)} AND createdAt < ${new Date(new Date(`${to}T00:00:00+06:00`).getTime() + 86400000)} ORDER BY createdAt DESC LIMIT 20`,
      prisma.$queryRaw`EXPLAIN SELECT status, COUNT(*), SUM(totalAmount), SUM(paymentStatus = 'PAID') FROM \`Order\` WHERE deletedAt IS NULL GROUP BY status`,
      prisma.$queryRaw`EXPLAIN SELECT ost.orderId FROM OrderSearchToken ost INNER JOIN \`Order\` o ON o.id = ost.orderId WHERE o.deletedAt IS NULL AND ost.token IN ('n:ami') GROUP BY ost.orderId HAVING COUNT(DISTINCT ost.token) = 1`,
      prisma.$queryRaw`EXPLAIN SELECT ost.orderId FROM OrderSearchToken ost INNER JOIN \`Order\` o ON o.id = ost.orderId WHERE o.deletedAt IS NULL AND ost.token = 'p:0000' GROUP BY ost.orderId`,
      prisma.$queryRaw`EXPLAIN SELECT o.id FROM OrderCategory oc INNER JOIN \`Order\` o ON o.id = oc.orderId WHERE oc.categoryId = 'c1' AND o.deletedAt IS NULL`,
      prisma.$queryRaw`EXPLAIN SELECT source, status, COUNT(*), SUM(totalAmount) FROM \`Order\` WHERE deletedAt IS NULL AND createdAt >= NOW() - INTERVAL 30 DAY AND createdAt < NOW() GROUP BY source, status`,
      prisma.$queryRaw`EXPLAIN SELECT DATE(DATE_ADD(createdAt, INTERVAL 6 HOUR)), SUM(totalAmount) FROM \`Order\` WHERE deletedAt IS NULL AND createdAt >= NOW() - INTERVAL 30 DAY AND createdAt < NOW() GROUP BY DATE(DATE_ADD(createdAt, INTERVAL 6 HOUR))`,
    ]);
    slowQueryPlans = [orderListPlan, statusListPlan, sourceListPlan, dateListPlan, dashboardSummaryPlan, nameSearchPlan, phoneSearchPlan, staffCategoryPlan, sourceReportPlan, trendPlan];
  }
  console.log(JSON.stringify({ benchmarkDatabase: databaseName, seeded, results, slowQueryPlans }, (_key, value) => typeof value === 'bigint' ? value.toString() : value, 2));
} finally {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  if (staffUserRestore) await prisma.user.update({ where: { id: staffUserRestore.id }, data: { role: staffUserRestore.role, staffType: staffUserRestore.staffType, allowedCategories: staffUserRestore.allowedCategories as never } }).catch((error) => console.error(`[benchmark cleanup] staff user restore failed: ${String(error)}`));
  if (staffSessionToken) await prisma.session.deleteMany({ where: { token: staffSessionToken } }).catch(() => {});
  if (sessionToken) await prisma.session.deleteMany({ where: { token: sessionToken } }).catch((error) => console.error(`[benchmark cleanup] session cleanup failed: ${String(error)}`));
  if (shouldCleanupFakeOrders) await removeFakeData().catch((error) => console.error(`[benchmark cleanup] fake row cleanup failed: ${String(error)}`));
  await prisma.$disconnect().catch(() => {});
}
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
