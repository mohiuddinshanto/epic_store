import "dotenv/config";
import assert from "node:assert/strict";
import app from "../api/server.js";
import { prisma } from "../api/lib/prisma.js";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

assertDisposableTestDatabase();
requireConfirmedDatabase(process.env.DATABASE_URL, process.argv.slice(2), ["_test", "_bench"]);

// Checkout route tests never deliver notifications to real devices.
process.env.VAPID_PUBLIC_KEY = "";
process.env.VAPID_PRIVATE_KEY = "";

type Scenario = {
  product: Record<string, unknown> | null;
  variation?: Record<string, unknown> | null;
  stock?: number | null;
  variationStock?: number | null;
  updates: number[];
};
type UpdateArgs = { where: { id: string; isActive?: boolean; status?: string; stock?: { gte: number } }; data: { stock: { decrement: number } } };
type Tx = {
  product: { findUnique: (args: unknown) => Promise<unknown>; findFirst: (args: unknown) => Promise<unknown>; updateMany: (args: UpdateArgs) => Promise<{ count: number }> };
  productVariation: { findFirst: (args: { where?: { id?: string; status?: string } }) => Promise<unknown>; updateMany: (args: UpdateArgs) => Promise<{ count: number }> };
  order: { create: (args: { data: Record<string, unknown> }) => Promise<Record<string, unknown>> };
  orderSearchToken: { createMany: (args: { data: Array<Record<string, unknown>> }) => Promise<{ count: number }> };
  orderCategory: { createMany: (args: { data: Array<Record<string, unknown>> }) => Promise<{ count: number }> };
  orderStatusHistory: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> };
};
type MockPrisma = {
  $transaction: (callback: (tx: Tx) => Promise<unknown>) => Promise<unknown>;
  product: { findUnique: (args: unknown) => Promise<unknown>; updateMany: (args: UpdateArgs) => Promise<{ count: number }> };
  productVariation: { findFirst: (args: { where?: { id?: string; status?: string } }) => Promise<unknown>; updateMany: (args: UpdateArgs) => Promise<{ count: number }> };
  order: { findFirst: (...args: unknown[]) => Promise<unknown>; findUnique: (...args: unknown[]) => Promise<unknown> };
  storeConfig: { findUnique: (...args: unknown[]) => Promise<unknown> };
};

const db = prisma as unknown as MockPrisma;
const originals = {
  transaction: db.$transaction,
  productFind: db.product.findUnique,
  productUpdate: db.product.updateMany,
  variationFind: db.productVariation.findFirst,
  variationUpdate: db.productVariation.updateMany,
  orderFindFirst: db.order.findFirst,
  orderFindUnique: db.order.findUnique,
  configFind: db.storeConfig.findUnique,
};
let scenario: Scenario;
const ordersByCheckoutSession = new Map<string, Record<string, unknown>>();
let createdOrderCount = 0;
let requestIpCounter = 1;

const productState = (values: { id: string; name: string; active?: boolean; type?: string; manageStock?: boolean; stock?: number | null; showOnHome?: boolean }): Scenario["product"] => ({
  id: values.id, name: values.name, isActive: values.active ?? true, productType: values.type ?? "SIMPLE",
  price: 100, salePrice: null, sku: null, categoryId: "category-1", categoryLinks: [],
  manageStock: values.manageStock ?? true, stock: values.stock ?? 5, showOnHome: values.showOnHome ?? true,
});

function setupScenario(next: Scenario) { scenario = next; }

db.storeConfig.findUnique = async () => ({
  id: "store-config-singleton", storeName: "Checkout test", featureFlags: { cod: true, coupons: true },
  paymentConfig: null, checkoutForm: null, shippingConfig: { defaultCharge: 0 }, enableIpLimit: false,
  emailConfig: null, themeSettings: null,
});
db.order.findFirst = async () => null;
db.order.findUnique = async (args: unknown) => { const key = (args as { where?: { checkoutSessionId?: string } }).where?.checkoutSessionId; return key ? ordersByCheckoutSession.get(key) ?? null : null; };
db.$transaction = async (callback) => {
  const beforeStock = scenario.stock;
  const beforeVariationStock = scenario.variationStock;
  const tx: Tx = {
    product: {
      findUnique: async () => scenario.product,
      findFirst: async (args: unknown) => scenario.product && ((args as { where?: { deletedAt?: null } }).where?.deletedAt !== null || scenario.product.deletedAt == null) ? scenario.product : null,
      updateMany: async ({ where, data }) => {
        scenario.updates.push(data.stock.decrement);
        if (!scenario.product || scenario.product.isActive !== true || scenario.stock == null || scenario.stock < (where.stock?.gte ?? 0)) return { count: 0 };
        scenario.stock -= data.stock.decrement;
        return { count: 1 };
      },
    },
    productVariation: {
      findFirst: async ({ where }) =>
        scenario.variation && scenario.variation.id === where?.id && scenario.variation.status === where?.status ? scenario.variation : null,
      updateMany: async ({ where, data }) => {
        scenario.updates.push(data.stock.decrement);
        if (!scenario.variation || scenario.variation.status !== where.status || scenario.variationStock == null || scenario.variationStock < (where.stock?.gte ?? 0)) return { count: 0 };
        scenario.variationStock -= data.stock.decrement;
        return { count: 1 };
      },
    },
    order: {
      create: async ({ data }) => { const created = { ...data, id: `test-order-${++createdOrderCount}`, status: "PENDING", paymentStatus: "UNPAID", createdAt: new Date() }; if (typeof data.checkoutSessionId === "string") ordersByCheckoutSession.set(data.checkoutSessionId, created); return created; },
    },
    orderSearchToken: { createMany: async ({ data }) => ({ count: data.length }) },
    orderCategory: { createMany: async ({ data }) => ({ count: data.length }) },
    orderStatusHistory: { create: async () => ({ id: "history-1" }) },
  };
  try { return await callback(tx); }
  catch (error) { scenario.stock = beforeStock; scenario.variationStock = beforeVariationStock; throw error; }
};
db.product.findUnique = async () => scenario.product;
db.product.updateMany = async (args) => scenario.updates.length ? { count: 1 } : { count: 0 };
db.productVariation.findFirst = async () => scenario.variation ?? null;
db.productVariation.updateMany = async () => ({ count: 1 });

async function main() {
const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Could not start checkout test server");
const baseUrl = `http://127.0.0.1:${address.port}`;
const baseDetails = { name: "Test Buyer", phone: "01700000000", address: "House 1", district: "Dhaka", division: "Dhaka" };

async function submit(items: { productId: string; qty: number; variationId?: string }[], checkoutSessionId?: string, shippingDetails = baseDetails) {
  return fetch(`${baseUrl}/api/orders`, {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${requestIpCounter++}` },
    body: JSON.stringify({ paymentMethod: "COD", shippingDetails, orderItems: items, ...(checkoutSessionId ? { checkoutSessionId } : {}) }),
  });
}

const results: string[] = [];
try {
  const run = async (name: string, test: () => Promise<void>) => { await test(); results.push(name); };
  await run("active tracked simple product decrements stock", async () => {
    setupScenario({ product: productState({ id: "p", name: "Tracked", stock: 4 }), stock: 4, updates: [] });
    const response = await submit([{ productId: "p", qty: 1 }]);
    assert.equal(response.status, 201); assert.equal(scenario.stock, 3); assert.deepEqual(scenario.updates, [1]);
  });
  await run("zero stock rejects and transaction rolls back", async () => {
    setupScenario({ product: productState({ id: "p", name: "Empty", stock: 0 }), stock: 0, updates: [] });
    const response = await submit([{ productId: "p", qty: 1 }]); const body = await response.json();
    assert.equal(response.status, 409); assert.equal(body.code, "OUT_OF_STOCK"); assert.equal(scenario.stock, 0);
  });
  await run("inactive product is rejected", async () => {
    setupScenario({ product: productState({ id: "p", name: "Hidden", active: false }), stock: 5, updates: [] });
    const response = await submit([{ productId: "p", qty: 1 }]); const body = await response.json();
    assert.equal(response.status, 409); assert.equal(body.code, "PRODUCT_INACTIVE"); assert.deepEqual(scenario.updates, []);
  });
  await run("malformed Bangladesh phone is rejected before stock changes", async () => {
    setupScenario({ product: productState({ id: "p", name: "Tracked", stock: 5 }), stock: 5, updates: [] });
    const response = await submit([{ productId: "p", qty: 1 }], undefined, { ...baseDetails, phone: "123" }); const body = await response.json();
    assert.equal(response.status, 400); assert.equal(body.code, "INVALID_PHONE"); assert.deepEqual(scenario.updates, []);
  });
  await run("empty required address is rejected before stock changes", async () => {
    setupScenario({ product: productState({ id: "p", name: "Tracked", stock: 5 }), stock: 5, updates: [] });
    const response = await submit([{ productId: "p", qty: 1 }], undefined, { ...baseDetails, address: " " });
    assert.equal(response.status, 400); assert.deepEqual(scenario.updates, []);
  });
  await run("homepage-hidden active product remains orderable", async () => {
    setupScenario({ product: productState({ id: "p", name: "Not on home", showOnHome: false }), stock: 5, updates: [] });
    assert.equal((await submit([{ productId: "p", qty: 1 }])).status, 201);
  });
  await run("stock tracking off accepts zero or null stock", async () => {
    for (const stock of [0, null]) {
      setupScenario({ product: productState({ id: "p", name: "Untracked", manageStock: false, stock }), stock, updates: [] });
      assert.equal((await submit([{ productId: "p", qty: 1 }])).status, 201);
      assert.deepEqual(scenario.updates, []);
    }
  });
  await run("tracked null stock rejects safely", async () => {
    setupScenario({ product: productState({ id: "p", name: "Null stock", stock: null }), stock: null, updates: [] });
    const response = await submit([{ productId: "p", qty: 1 }]); const body = await response.json();
    assert.equal(response.status, 409); assert.equal(body.code, "OUT_OF_STOCK");
  });
  await run("variation stock controls variable product regardless of parent stock", async () => {
    const variation = { id: "v", productId: "p", name: "Blue / M", status: "active", price: 120, salePrice: null, sku: null, manageStock: true };
    setupScenario({ product: productState({ id: "p", name: "Variable", type: "VARIABLE", stock: 0 }), variation, stock: 0, variationStock: 3, updates: [] });
    assert.equal((await submit([{ productId: "p", variationId: "v", qty: 1 }])).status, 201);
    assert.equal(scenario.variationStock, 2); assert.deepEqual(scenario.updates, [1]);
  });
  await run("untracked active variation accepts zero or null variation stock", async () => {
    for (const stock of [0, null]) {
      const variation = { id: "v", productId: "p", name: "One option", status: "active", price: 120, salePrice: null, sku: null, manageStock: false };
      setupScenario({ product: productState({ id: "p", name: "Variable", type: "VARIABLE", stock: 0 }), variation, stock: 0, variationStock: stock, updates: [] });
      assert.equal((await submit([{ productId: "p", variationId: "v", qty: 1 }])).status, 201);
      assert.deepEqual(scenario.updates, []);
    }
  });
  await run("variable item without a variation is rejected", async () => {
    setupScenario({ product: productState({ id: "p", name: "Variable", type: "VARIABLE" }), stock: 5, updates: [] });
    const response = await submit([{ productId: "p", qty: 1 }]); const body = await response.json();
    assert.equal(response.status, 400); assert.equal(body.code, "VARIATION_REQUIRED");
  });
  await run("inactive or mismatched variation is rejected", async () => {
    setupScenario({ product: productState({ id: "p", name: "Variable", type: "VARIABLE" }), variation: { id: "v", status: "disabled" }, stock: 5, updates: [] });
    const response = await submit([{ productId: "p", variationId: "v", qty: 1 }]); const body = await response.json();
    assert.equal(response.status, 409); assert.equal(body.code, "VARIATION_UNAVAILABLE");
  });
  await run("simple product rejects a supplied variation ID", async () => {
    setupScenario({ product: productState({ id: "p", name: "Simple" }), stock: 5, updates: [] });
    const response = await submit([{ productId: "p", variationId: "not-a-variant", qty: 1 }]); const body = await response.json();
    assert.equal(response.status, 400); assert.equal(body.code, "INVALID_VARIATION");
  });
  await run("removed product is reported as stale cart", async () => {
    setupScenario({ product: null, stock: null, updates: [] });
    const response = await submit([{ productId: "gone", qty: 1 }]); const body = await response.json();
    assert.equal(response.status, 404); assert.equal(body.code, "PRODUCT_REMOVED"); assert.equal(body.productId, "gone");
  });
  await run("soft-deleted product is rejected", async () => {
    setupScenario({ product: { ...productState({ id: "deleted", name: "Archived" }), deletedAt: new Date() }, stock: 5, updates: [] });
    const response = await submit([{ productId: "deleted", qty: 1 }]); const body = await response.json();
    assert.equal(response.status, 404); assert.equal(body.code, "PRODUCT_REMOVED"); assert.deepEqual(scenario.updates, []);
  });
  await run("checkout session retries return original order without a second stock decrement", async () => {
    setupScenario({ product: productState({ id: "p", name: "Tracked", stock: 5 }), stock: 5, updates: [] });
    const before = createdOrderCount; const session = "checkout-idempotency-00001";
    const first = await submit([{ productId: "p", qty: 1 }], session); const firstOrder = await first.json();
    const replay = await submit([{ productId: "p", qty: 1 }], session); const replayOrder = await replay.json();
    assert.equal(first.status, 201); assert.equal(replay.status, 200); assert.equal(replayOrder.id, firstOrder.id); assert.equal(replayOrder.idempotentReplay, true);
    assert.equal(createdOrderCount, before + 1); assert.equal(scenario.stock, 4); assert.deepEqual(scenario.updates, [1]);
  });
  await run("duplicate product lines aggregate quantity before stock comparison", async () => {
    setupScenario({ product: productState({ id: "p", name: "Tracked", stock: 2 }), stock: 2, updates: [] });
    const response = await submit([{ productId: "p", qty: 1 }, { productId: "p", qty: 2 }]); const body = await response.json();
    assert.equal(response.status, 409); assert.equal(body.code, "OUT_OF_STOCK"); assert.deepEqual(scenario.updates, [3]); assert.equal(scenario.stock, 2);
  });
  await run("duplicate lines reserve combined quantity once", async () => {
    setupScenario({ product: productState({ id: "p", name: "Tracked", stock: 5 }), stock: 5, updates: [] });
    const response = await submit([{ productId: "p", qty: 1 }, { productId: "p", qty: 2 }]);
    assert.equal(response.status, 201); assert.equal(scenario.stock, 2); assert.deepEqual(scenario.updates, [3]);
  });
  await run("duplicate variation lines aggregate per selected option", async () => {
    const variation = { id: "v", productId: "p", name: "Blue / M", status: "active", price: 120, salePrice: null, sku: null, manageStock: true };
    setupScenario({ product: productState({ id: "p", name: "Variable", type: "VARIABLE", stock: 0 }), variation, stock: 0, variationStock: 4, updates: [] });
    const response = await submit([{ productId: "p", variationId: "v", qty: 1 }, { productId: "p", variationId: "v", qty: 2 }]);
    assert.equal(response.status, 201); assert.equal(scenario.variationStock, 1); assert.deepEqual(scenario.updates, [3]);
  });
  console.log(JSON.stringify({ passed: true, cases: results }, null, 2));
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.$transaction = originals.transaction;
  db.product.findUnique = originals.productFind;
  db.product.updateMany = originals.productUpdate;
  db.productVariation.findFirst = originals.variationFind;
  db.productVariation.updateMany = originals.variationUpdate;
  db.order.findFirst = originals.orderFindFirst;
  db.order.findUnique = originals.orderFindUnique;
  db.storeConfig.findUnique = originals.configFind;
  await prisma.$disconnect();
}
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
