import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { orderSearchTokens } from "../api/order-search";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

async function main() {
const { database } = requireConfirmedDatabase(process.env.DATABASE_URL, process.argv, ["_bench"]);
const prisma = new PrismaClient();
const ids = Array.from({ length: 10 }, () => `createbench_${randomUUID()}`);
const durations: number[] = [];
let startingOrders = 0;
try {
  startingOrders = await prisma.order.count({ where: { deletedAt: null } });
  const jobs = ids.map(async (id, index) => {
    const name = `Concurrent Create ${index} Customer`;
    const phone = `01890000${String(index).padStart(3, "0")}`;
    const tokens = orderSearchTokens(name, phone);
    const started = performance.now();
    await prisma.$transaction(async (tx) => {
      await tx.order.create({ data: {
        id, ipAddress: "127.0.0.1", status: "PENDING", paymentMethod: "COD", paymentStatus: "UNPAID",
        subtotal: 100, shippingCharge: 0, totalAmount: 100,
        shippingDetails: { name, phone, address: "Benchmark lane", _source: { version: 1, source: "Direct" } },
        orderItems: [{ productId: "bench-product", name: "Concurrent create item", qty: 1, price: 100, categoryId: "c1" }],
        source: "Direct", customerName: name, customerPhone: phone,
      } });
      await tx.orderSearchToken.createMany({ data: tokens.map((token) => ({ orderId: id, token })) });
      await tx.orderCategory.create({ data: { orderId: id, categoryId: "c1" } });
    });
    return Math.round(performance.now() - started);
  });
  durations.push(...await Promise.all(jobs));
  const tokenCount = await prisma.orderSearchToken.count({ where: { orderId: { in: ids } } });
  const categoryCount = await prisma.orderCategory.count({ where: { orderId: { in: ids } } });
  const orderCount = await prisma.order.count({ where: { id: { in: ids } } });
  assert.equal(orderCount, 10, "All ten concurrent orders should have committed");
  assert.equal(categoryCount, 10, "Every order should have its category mapping");
  assert.ok(tokenCount > 10, "Search tokens should have been inserted for each order");
  const sorted = [...durations].sort((a, b) => a - b);
  console.log(JSON.stringify({ database, concurrency: 10, orders: orderCount, tokenRows: tokenCount, categoryRows: categoryCount, eachMs: durations, minMs: sorted[0], medianMs: Math.round((sorted[4] + sorted[5]) / 2), p95Ms: sorted[9], maxMs: sorted[9], targetMs: 500, passed: sorted[9] < 500 }, null, 2));
  assert.ok(sorted[9] < 500, `Order creation exceeded 500ms (max ${sorted[9]}ms)`);
} finally {
  await prisma.order.deleteMany({ where: { id: { in: ids } } }).catch((error) => console.error(`[create benchmark cleanup] ${String(error)}`));
  const remainingOrders = await prisma.order.count({ where: { deletedAt: null } }).catch(() => -1);
  console.log(JSON.stringify({ database, startingOrders, remainingOrders }));
  await prisma.$disconnect();
}
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
