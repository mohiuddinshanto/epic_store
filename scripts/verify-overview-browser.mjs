import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

assertDisposableTestDatabase();

const browserPath = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ headless: true, executablePath: browserPath, args: ["--no-sandbox"] });
const calls = { dashboard: 0, lists: [], status: 0, currentStatus: "PENDING" };
const statusKeys = ["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "DELIVERED", "CANCELLED"];
const dashboard = () => ({
  products: 2, recentOrders: [], customers: 0, pendingReviews: 0, lowStock: [], statusCounts: Object.fromEntries(statusKeys.map((status) => [status, status === calls.currentStatus ? 1 : 0])), payment: {},
  totalOrders: 1, allTimeStatusCounts: { CANCELLED: { count: 0, amount: 0 } }, pendingRevenue: { count: 0, amount: 0 },
  selectedStatusAmounts: { [calls.currentStatus]: 1200 }, selectedDateTotal: { count: 1, amount: 1200, average: 1200 },
  totalOrderAmount: 1200, averageOrderValue: 1200, today: { count: 1, gross: 1200 }, yesterday: { count: 1, gross: 1200 },
  pending: { count: 1, amount: 1200 }, codOutstanding: { count: 0, amount: 0 }, selectedDate: "2026-12-16",
  selectedOrders: [], priorDayOrders: [], priorDayAmount: 0, selectedCheckouts: [],
  selectedStatusCounts: Object.fromEntries(statusKeys.map((status) => [status, { count: status === calls.currentStatus ? 1 : 0, amount: status === calls.currentStatus ? 1200 : 0 }])),
  yesterdayNonCancelled: 1, paidOrders: { count: 0, amount: 0 }, allCancelled: { count: 0, amount: 0 },
  incompleteCheckout: { count: 0, amount: 0 }, alerts: { oldPending: [], deliveredUnpaid: [], confirmedUnsent: [] }, salesTrend: [],
  courierStats: [{ key: "steadfast", name: "Steadfast", total: 8, pending: 3, delivered: 2, partialDelivered: 1, holdReview: 1, cancelledReturned: 1, other: 0, paid: 2, totalAmount: 8000, pendingAmount: 3000, deliveredAmount: 2500, paidAmount: 2000 }], 
});
const order = () => ({
  id: "order-12345678", status: calls.currentStatus, paymentStatus: "UNPAID", totalAmount: "1200",
  createdAt: "2026-12-16T09:00:00.000Z", customerId: null,
  shippingDetails: { name: "Test Customer", phone: "01700000000" }, orderItems: [],
});

async function testViewport(width) {
  calls.currentStatus = "PENDING";
  const context = await browser.newContext({ viewport: { width, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.setDefaultNavigationTimeout(60000);
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/admin/config") return route.fulfill({ json: {
      storeName: "Test Store", featureFlags: { cod: true, reviews: true, wishlist: true, coupons: true, addToCart: true, checkoutEmail: false, bottomNav: true },
      emailConfigured: false, courierConfigured: true, storageConfigured: false, shippingConfig: {},
      courierConfig: { steadfast: { enabled: true }, pathao: { enabled: true }, redx: { enabled: false } },
    } });
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: { user: { role: "ADMIN" } } });
    if (url.pathname === "/api/admin/dashboard") { calls.dashboard++; return route.fulfill({ json: dashboard() }); }
    if (url.pathname === "/api/admin/dashboard/list") {
      const metric = url.searchParams.get("metric");
      calls.lists.push({ metric, from: url.searchParams.get("from"), to: url.searchParams.get("to") });
      const count = metric === "PRODUCTS" ? 2 : ["INCOMPLETE", "PAID", "ALL_CANCELLED"].includes(metric) ? 0 : metric === "TOTAL" || metric === "YESTERDAY" || metric === "SELECTED_TOTAL" || metric === calls.currentStatus ? 1 : 0;
      const items = count === 1 ? [order()] : [];
      const products = metric === "PRODUCTS" ? [{ id: "p1", name: "Item One", sku: "SKU-1", price: 600, stock: 5, isActive: true }, { id: "p2", name: "Item Two", sku: null, price: 600, stock: 0, isActive: false }] : undefined;
      return route.fulfill({ json: { count, amount: count * 1200, items, products } });
    }
    if (url.pathname.startsWith("/api/admin/orders/") && route.request().method() === "PATCH") {
      calls.status++; calls.currentStatus = JSON.parse(route.request().postData()).status;
      return route.fulfill({ json: { ok: true } });
    }
    if (url.pathname === "/api/admin/push/key") return route.fulfill({ json: { key: null } });
    return route.fulfill({ json: {} });
  });

  await page.goto(`${process.env.BASE_URL || "http://localhost:3100"}/admin`, { waitUntil: "domcontentloaded" });
  await page.getByText("Store overview", { exact: true }).waitFor({ timeout: 45000 });
  const selectedSection = page.getByRole("heading", { name: "Today's Work" }).locator("xpath=ancestor::section[1]");
  const allTimeSection = page.getByRole("heading", { name: "All-Time Stats" }).locator("xpath=ancestor::section[1]");
  const courierSection = page.getByRole("heading", { name: "Courier Parcels" }).locator("xpath=ancestor::section[1]");
  await courierSection.waitFor();
  const headingOrder = await page.evaluate(() => [...document.querySelectorAll("h3")].map((heading) => heading.textContent.trim()));
  assert.ok(headingOrder.indexOf("All-Time Stats") < headingOrder.indexOf("Courier Parcels"), "Courier Parcels should come after All-Time Stats");
  assert.ok(headingOrder.indexOf("Courier Parcels") < headingOrder.indexOf("Date filter"), "Courier Parcels should come before the date filter");
  const courierText = await courierSection.innerText();
  for (const text of ["Steadfast", "8 parcels sent", "Pending", "Delivered / Clear", "Paid", "Hold / Review", "Partial", "Cancelled / Returned", "Pathao", "No parcels sent with this courier yet."]) assert.ok(courierText.includes(text), `Courier Parcels should show ${text}`); 
  const grid = selectedSection.locator("div.grid-cols-2").first();
  assert.equal(await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length), width >= 1024 ? 4 : width >= 640 ? 3 : 2, `${width}px should use the expected responsive card columns`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `${width}px page should not scroll horizontally`);

  const selectedCards = ["Incomplete Orders", "Pending Orders", "Confirmed Orders", "Hold Orders", "In Courier Orders", "Today's Orders", "Yesterday's Orders"];
  for (const label of selectedCards) {
    const trigger = selectedSection.getByRole("button", { name: new RegExp(label, "i") }).first();
    await trigger.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute("aria-modal"), "true");
    if (width === 375 && ["Pending Orders", "Yesterday's Orders", "Today's Orders"].includes(label)) await dialog.getByText("Test Customer").first().waitFor();
    const expected = label === "Yesterday's Orders" ? "yesterday" : label === "Incomplete Orders" ? "today" : ["Pending Orders", "Confirmed Orders", "Hold Orders", "In Courier Orders"].includes(label) ? "all" : "custom";
    assert.equal(await page.locator('[aria-label="List date preset"]').inputValue(), expected);
    const expectedCount = label === "Incomplete Orders" ? 0 : label === "Pending Orders" ? Number(calls.currentStatus === "PENDING") : ["Today's Orders", "Yesterday's Orders"].includes(label) ? 1 : 0;
    await page.waitForFunction((count) => Array.from(document.querySelector('[role="dialog"]')?.querySelectorAll("span") || []).some((span) => new RegExp(`^${count} (orders|products|checkouts)`).test(span.textContent || "")), expectedCount);
    const summary = await dialog.locator("span").filter({ hasText: /orders|products|checkouts/ }).last().innerText();
    assert.ok(summary.startsWith(`${expectedCount} `), `${label}: modal count should equal its card count (${summary})`);
    if (label === "Pending Orders" && width === 375) {
      for (const text of ["#order-12", "Test Customer", "01700000000", "UNPAID", "৳ 1,200"]) await dialog.getByText(text, { exact: true }).first().waitFor();
      const formattedDate = await page.evaluate(() => new Date("2026-12-16T09:00:00.000Z").toLocaleString());
      await dialog.getByText(formattedDate, { exact: true }).first().waitFor();
    }
    assert.equal(await page.evaluate(() => document.body.style.overflow), "hidden");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.notEqual(await page.evaluate(() => document.body.style.overflow), "hidden");
    assert.ok((await page.evaluate(() => document.activeElement?.textContent || "")).includes(label), `${label}: focus should return to its card`);
  }
  for (const label of ["Total Orders", "Paid Orders", "Cancelled", "Products"]) {
    const trigger = allTimeSection.getByRole("button", { name: new RegExp(label, "i") }).first();
    await trigger.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(await page.locator('[aria-label="List date preset"]').inputValue(), "all");
    const expectedCount = label === "Total Orders" ? 1 : label === "Products" ? 2 : 0;
    await page.waitForFunction((count) => Array.from(document.querySelector('[role="dialog"]')?.querySelectorAll("span") || []).some((span) => new RegExp(`^${count} (orders|products|checkouts)`).test(span.textContent || "")), expectedCount);
    const summary = await dialog.locator("span").filter({ hasText: /orders|products|checkouts/ }).last().innerText();
    assert.ok(summary.startsWith(`${expectedCount} `), `${label}: modal count should equal its card count (${summary})`);
    await page.getByRole("button", { name: "Close order list" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.notEqual(await page.evaluate(() => document.body.style.overflow), "hidden");
    assert.ok((await page.evaluate(() => document.activeElement?.textContent || "")).includes(label), `${label}: focus should return to its card`);
  }

  await selectedSection.getByRole("button", { name: /Pending Orders/i }).first().click();
  await page.getByRole("dialog").waitFor();
  const dateFilter = page.locator('[aria-label="List date preset"]');
  await dateFilter.selectOption("all");
  await page.waitForTimeout(80);
  assert.equal(calls.lists.at(-1).from, null);
  for (const preset of ["today", "yesterday", "7days"]) {
    await dateFilter.selectOption(preset);
    await page.waitForTimeout(80);
    assert.ok(calls.lists.at(-1).from && calls.lists.at(-1).to, `${preset} should send a date range`);
  }
  await dateFilter.selectOption("custom");
  await page.locator('[aria-label="From date"]').fill("2026-12-01");
  await page.locator('[aria-label="To date"]').fill("2026-12-10");
  await page.waitForTimeout(100);
  assert.equal(calls.lists.at(-1).from, "2026-12-01");
  assert.equal(calls.lists.at(-1).to, "2026-12-10");

  await page.mouse.click(2, 2);
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await selectedSection.getByRole("button", { name: /Pending Orders/i }).first().click();
  await page.getByRole("dialog").waitFor();
  const dashboardBefore = calls.dashboard, listBefore = calls.lists.length;
  await page.getByRole("button", { name: /Change status for order/ }).first().click();
  await page.getByRole("option", { name: "Delivered" }).click();
  await page.waitForTimeout(500);
  assert.ok(calls.status > 0, "status update request should be sent");
  await page.getByText("No matching orders", { exact: true }).waitFor();
  await page.waitForTimeout(350);
  assert.ok(calls.dashboard > dashboardBefore, "dashboard cards should reload after status update");
  assert.ok(calls.lists.length > listBefore, "order list should reload after status update");
  await selectedSection.getByRole("button", { name: /Pending Orders/i }).getByText("0", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Close order list" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await context.close();
  return { width, columns: width >= 1024 ? 4 : width >= 640 ? 3 : 2, noHorizontalScroll: true, cardsOpened: selectedCards.length + 4, courierSection: true, datePresets: true, escapeBackdropX: true, statusAndDashboardRefresh: true };
}

async function testCheckoutClientCases() {
  const scenarios = [
    { name: "legacy composite variant ID", cart: [{ id: "parent__v1", name: "Legacy shirt", price: 100, qty: 1, categoryId: "c1" }], expected: { productId: "parent", variationId: "v1" }, response: { status: 200, body: { id: "test-order" } } },
    { name: "removed product is cleaned", cart: [{ id: "removed", name: "Removed item", price: 100, qty: 1, categoryId: "c1" }], response: { status: 404, body: { code: "PRODUCT_REMOVED", productId: "removed", error: "Removed product was cleared" } }, expectRemoved: true },
    { name: "inactive product is cleaned", cart: [{ id: "inactive", name: "Inactive item", price: 100, qty: 1, categoryId: "c1" }], response: { status: 409, body: { code: "PRODUCT_INACTIVE", productId: "inactive", error: "Inactive product was cleared" } }, expectRemoved: true },
    { name: "unavailable variation is cleaned", cart: [{ id: "parent__gone", variationId: "gone", name: "Shirt", price: 100, qty: 1, categoryId: "c1" }], response: { status: 409, body: { code: "VARIATION_UNAVAILABLE", productId: "parent", variationId: "gone", error: "Unavailable variation was cleared" } }, expectRemoved: true },
    { name: "invalid variation is cleaned", cart: [{ id: "parent__invalid", variationId: "invalid", name: "Shirt", price: 100, qty: 1, categoryId: "c1" }], response: { status: 400, body: { code: "INVALID_VARIATION", productId: "parent", variationId: "invalid", error: "Invalid variation was cleared" } }, expectRemoved: true },
    { name: "out of stock stays in cart", cart: [{ id: "stocked", name: "Tracked item", price: 100, qty: 1, categoryId: "c1" }], response: { status: 409, body: { code: "OUT_OF_STOCK", productId: "stocked", error: "Tracked item is out of stock" } }, expectRemoved: false },
    { name: "variable product requires an option", cart: [{ id: "parent", name: "Shirt", price: 100, qty: 1, categoryId: "c1" }], response: { status: 400, body: { code: "VARIATION_REQUIRED", productId: "parent", error: "Choose an option" } }, expectRemoved: false },
    { name: "duplicate cart rows are sent for server aggregation", cart: [{ id: "same", name: "Item", price: 100, qty: 1, categoryId: "c1" }, { id: "same", name: "Item", price: 100, qty: 2, categoryId: "c1" }], response: { status: 200, body: { id: "test-order" } }, expectedLines: 2 },
  ];
  const results = [];
  for (const scenario of scenarios) {
    let postedItems = null;
    const context = await browser.newContext({ viewport: { width: 375, height: 844 } });
    await context.addInitScript((cart) => localStorage.setItem("epic-cart", JSON.stringify(cart)), scenario.cart);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(60000);
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/store/checkout-options") return route.fulfill({ json: { methods: [{ id: "COD", label: "Cash on Delivery" }], form: {}, shippingConfig: { defaultCharge: 0 } } });
      if (url.pathname === "/api/orders" && route.request().method() === "POST") {
        postedItems = JSON.parse(route.request().postData()).orderItems;
        return route.fulfill({ status: scenario.response.status, json: scenario.response.body });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto(`${process.env.BASE_URL || "http://localhost:3100"}/checkout`, { waitUntil: "domcontentloaded" });
    await page.locator('input[name="name"]').fill("Test Buyer");
    await page.locator('input[name="phone"]').fill("01700000000");
    await page.locator('input[name="address"]').fill("House 1, Dhaka");
    await page.locator('input[name="district"]').fill("Dhaka");
    await page.locator('input[name="division"]').fill("Dhaka");
    await page.getByRole("button", { name: /Place Order/ }).click();
    await page.waitForTimeout(300);
    assert.ok(postedItems, `${scenario.name}: checkout request should be sent`);
    if (scenario.expected) {
      assert.equal(postedItems[0].productId, scenario.expected.productId);
      assert.equal(postedItems[0].variationId, scenario.expected.variationId);
    }
    if (scenario.expectedLines) assert.equal(postedItems.length, scenario.expectedLines);
    if (scenario.expectRemoved !== undefined) {
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("epic-cart") || "[]"));
      assert.equal(saved.length === 0, scenario.expectRemoved, `${scenario.name}: cart cleanup expectation`);
    }
    results.push(scenario.name);
    await context.close();
  }
  return results;
}

try {
  const results = [await testViewport(375), await testViewport(768), await testViewport(1280)];
  const checkoutCases = await testCheckoutClientCases();
  console.log(JSON.stringify({ passed: true, results, checkoutClientCases: checkoutCases, listRequests: calls.lists.length, dashboardRequests: calls.dashboard, statusRequests: calls.status }, null, 2));
} finally {
  await browser.close();
}
