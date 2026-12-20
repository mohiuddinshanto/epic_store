import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { PrismaClient } from "@prisma/client";
import app from "../api/server";
import { orderSearchTokens } from "../api/order-search";

async function main() {
const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.slice(1);
if (!dbName.endsWith("_test")) throw new Error("Refusing API smoke test outside a _test database");
const prisma = new PrismaClient();
const id = `smoke-order-${randomUUID()}`;
const token = `smoke-session-${randomUUID()}`;
let server: ReturnType<typeof app.listen> | undefined;
try {
  const admin = await prisma.user.findFirst({ where: { role: "ADMIN" }, select: { id: true } });
  if (!admin) throw new Error("Test database has no admin account");
  await prisma.order.create({ data: { id, ipAddress: "127.0.0.1", status: "PENDING", paymentMethod: "COD", paymentStatus: "UNPAID", subtotal: 100, shippingCharge: 0, totalAmount: 100, shippingDetails: { name: "Mariam OrderScale Smoke", phone: "01812345678", address: "Test address" }, orderItems: [{ name: "Smoke item", qty: 1, price: 100, categoryId: "c1" }], customerName: "Mariam OrderScale Smoke", customerPhone: "01812345678" } });
  await prisma.orderSearchToken.createMany({ data: orderSearchTokens("Mariam OrderScale Smoke", "01812345678").map((searchToken) => ({ orderId: id, token: searchToken })) });
  await prisma.orderCategory.create({ data: { orderId: id, categoryId: "c1" } });
  await prisma.session.create({ data: { userId: admin.id, token, expiresAt: new Date(Date.now() + 300_000) } });
  server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw new Error("API server failed to start");
  const base = `http://127.0.0.1:${address.port}`;
  for (const [label, q] of [["name middle", "ariam"], ["phone last four", "5678"], ["order ID prefix", id.slice(0, 15)]] as const) {
    const response = await fetch(`${base}/api/admin/orders?q=${encodeURIComponent(q)}`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await response.json() as { items?: Array<{ id: string }> };
    if (!response.ok || !body.items?.some((order) => order.id === id)) throw new Error(`${label} search failed`);
  }
  const update = await fetch(`${base}/api/admin/orders/${encodeURIComponent(id)}`, { method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ status: "CONFIRMED" }) });
  if (!update.ok) throw new Error(`Status change failed: ${update.status}`);
  console.log("Small-scale API smoke passed: create order, name-middle/phone-last4/ID-prefix search, status change.");
} finally {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  await prisma.activityLog.deleteMany({ where: { entityType: "Order", entityId: id } }).catch(() => {});
  await prisma.session.deleteMany({ where: { token } }).catch(() => {});
  await prisma.order.deleteMany({ where: { id } }).catch(() => {});
  await prisma.$disconnect();
}
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
