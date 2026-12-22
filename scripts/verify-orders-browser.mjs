import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

assertDisposableTestDatabase();

const executablePath = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const baseUrl = process.env.BASE_URL || "http://localhost:3100";
const browser = await chromium.launch({ headless: true, executablePath, args: ["--no-sandbox"] });

function makeOrder(id, overrides = {}) {
  return {
    id, status: "PENDING", totalAmount: "1250", createdAt: "2026-12-16T06:00:00.000Z", paymentStatus: "UNPAID", customerId: null,
    shippingDetails: { name: `Buyer ${id}`, phone: "01712345678", address: "House 10, Road 2", district: "Dhaka", division: "Dhaka" },
    orderItems: [{ name: "Test shirt", qty: 1, price: 1250 }], subtotal: "1250", shippingCharge: "0", duplicateCount: 0, riskCount: 0, ...overrides,
  };
}

async function createPage(width, records, failedIds = new Set()) {
  const context = await browser.newContext({ viewport: { width, height: 850 } });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("dialog", (dialog) => dialog.accept());
  const requests = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === "/api/admin/config") return route.fulfill({ json: { storeName: "Test Store", courierConfig: { steadfast: { enabled: true }, pathao: { enabled: true }, redx: { enabled: true } }, featureFlags: {} } });
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: { user: { role: "ADMIN" } } });
    if (url.pathname === "/api/admin/orders/archived") return route.fulfill({ json: [] });
    if (url.pathname.endsWith("/status-history")) return route.fulfill({ json: [{ id: "h1", fromStatus: null, toStatus: records[0]?.status ?? "PENDING", paymentStatus: "UNPAID", createdAt: "2026-12-16T06:00:00.000Z" }] });
    if (url.pathname === "/api/admin/orders" && method === "GET") {
      const q = url.searchParams.get("q")?.toLowerCase();
      const status = url.searchParams.get("status");
      const paid = url.searchParams.get("paid") === "true";
      const items = records.filter((order) => (!q || order.id.toLowerCase().includes(q) || order.shippingDetails.name.toLowerCase().includes(q) || order.shippingDetails.phone.includes(q)) && (!status || (status === "IN_COURIER" ? ["IN_COURIER", "SHIPPED"].includes(order.status) : order.status === status)) && (!paid || order.paymentStatus === "PAID"));
      const counts = Object.fromEntries(["PENDING", "CONFIRMED", "HOLD", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED"].map((key) => [key, records.filter((order) => order.status === key).length]));
      return route.fulfill({ json: { items: items.slice(0, 20), total: items.length, allCount: items.length, page: 1, limit: 20, hasMore: false, statusCounts: counts, paidCount: records.filter((order) => order.paymentStatus === "PAID").length, todayCount: items.length } });
    }
    if (url.pathname === "/api/admin/abandoned-checkouts") return route.fulfill({ json: { count: 0, items: [] } });
    if (url.pathname.startsWith("/api/admin/orders/") && method === "PATCH") {
      const id = decodeURIComponent(url.pathname.split("/").at(-1));
      const body = route.request().postDataJSON();
      requests.push({ id, body });
      if (failedIds.has(id)) return route.fulfill({ status: 409, json: { error: "Fixture failure" } });
      const order = records.find((candidate) => candidate.id === id);
      const undoSnapshot = { status: order.status, paymentStatus: order.paymentStatus, followUpAt: order.followUpAt ?? null, courierName: order.courierName ?? null, courierTrackingId: order.courierTrackingId ?? null };
      Object.assign(order, body);
      order.updatedAt = "2026-12-16T07:00:00.000Z";
      return route.fulfill({ json: { ...order, undoSnapshot } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(`${baseUrl}/admin?section=orders`, { waitUntil: "domcontentloaded" });
  await page.getByRole("navigation", { name: "Mobile admin navigation" }).waitFor().catch(() => {});
  const allTab = page.getByRole("tab", { name: /All/ });
  try {
    await allTab.waitFor();
  } catch (error) {
    const state = await page.evaluate(() => ({ title: document.title, url: location.href, body: document.body.innerText.slice(0, 1200), inputs: [...document.querySelectorAll("input")].map(input => ({ type: input.type, aria: input.getAttribute("aria-label"), placeholder: input.placeholder })) }));
    throw new Error(`Orders browser fixture did not render its All status tab: ${JSON.stringify(state)}; ${error.message}`);
  }
  return { context, page, requests };
}

try {
  const flowOrder = makeOrder("flow-order-001", { duplicateCount: 1, riskCount: 2 });
  const flow = await createPage(360, [flowOrder]);
  const { page } = flow;
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360, "360px order page has no horizontal overflow");
  await page.getByText("Same-day duplicate").waitFor();
  await page.getByText("Risk: 2").waitFor();
  assert.match(await page.getByRole("link", { name: "Call" }).getAttribute("href"), /^tel:\+8801712345678$/);
  assert.match(await page.getByRole("link", { name: "WhatsApp" }).getAttribute("href"), /^https:\/\/wa\.me\/8801712345678$/);
  const smallButtons = await page.locator("[aria-label='Mobile order list'] button, [aria-label='Mobile order list'] a").evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
  assert.ok(smallButtons.every((height) => height >= 44), "mobile card action targets are at least 44px");
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await page.getByRole("button", { name: "Send to Courier", exact: true }).click();
  const pathaoOption = page.getByRole("menuitem", { name: "Pathao" });
  await pathaoOption.waitFor({ state: "visible" });
  // React Aria's animated popup can detach its option during the pointer-click
  // stability window. Select the visible option through the same keyboard
  // path a user can use; later assertions still verify the full courier flow.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Mark Delivered", exact: true }).waitFor();
  await page.getByRole("button", { name: "Mark Delivered", exact: true }).click();
  await page.getByRole("button", { name: "Mark Paid", exact: true }).waitFor();
  await page.getByRole("button", { name: "Mark Paid", exact: true }).click();
  await page.getByRole("tab", { name: /Paid/ }).click();
  await page.getByText("Buyer flow-order-001", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("dialog").getByText("Status history").waitFor();
  await page.keyboard.press("Escape");
  await flow.context.close();

  const bulkRecords = [makeOrder("bulk-ok-1"), makeOrder("bulk-ok-2"), makeOrder("bulk-fail-3", { shippingDetails: { name: "Bad contact", phone: "invalid", address: "", district: "", division: "" } })];
  const bulk = await createPage(360, bulkRecords, new Set(["bulk-fail-3"]));
  const bulkPage = bulk.page;
  await bulkPage.locator("input[aria-label='Select order']").nth(0).check();
  await bulkPage.locator("input[aria-label='Select order']").nth(1).check();
  await bulkPage.locator("input[aria-label='Select order']").nth(2).check();
  await bulkPage.getByLabel("Bulk change status").selectOption("CONFIRMED");
  await bulkPage.getByRole("button", { name: "Apply" }).click();
  await bulkPage.getByText(/2 order\(s\) updated; 1 failed/).waitFor();
  assert.equal(bulkRecords.filter((order) => order.status === "CONFIRMED").length, 2);
  await bulkPage.locator("input[aria-label='Select order']").nth(0).check();
  await bulkPage.locator("input[aria-label='Select order']").nth(1).check();
  await bulkPage.locator("input[aria-label='Select order']").nth(2).check();
  await bulkPage.getByLabel("Bulk send to courier").selectOption("pathao");
  await bulkPage.getByRole("button", { name: "Send selected" }).click();
  await bulkPage.getByText(/2 sent; 1 failed/).waitFor();
  assert.equal(bulk.requests.filter((request) => request.body.courierName).length, 2, "only valid orders were sent to courier handler");
  await bulk.context.close();

  console.log(JSON.stringify({ passed: true, viewport: 360, statusFlow: ["PENDING", "CONFIRMED", "IN_COURIER", "DELIVERED", "PAID"], bulkOrders: 3, bulkFailureCovered: true, duplicateAndRiskBadges: true, mobileOverflow: false, tapTargets44px: true }, null, 2));
} finally { await browser.close(); }
