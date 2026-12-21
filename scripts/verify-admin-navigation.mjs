import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

assertDisposableTestDatabase();

const browserPath = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const baseUrl = process.env.BASE_URL || "http://localhost:3100";
const browser = await chromium.launch({ headless: true, executablePath: browserPath, args: ["--no-sandbox"] });

async function verifyRole(role, staffType, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/admin/config") return route.fulfill({ json: { storeName: "Test Store", featureFlags: { cod: true, reviews: true, wishlist: true, coupons: true, addToCart: true }, emailConfigured: false, courierConfigured: false, storageConfigured: false, shippingConfig: {} } });
    if (url.pathname === "/api/categories") return route.fulfill({ json: [] });
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: { user: { role, staffType } } });
    if (url.pathname === "/api/admin/dashboard") return route.fulfill({ json: { products: 0, recentOrders: [], customers: 0, pendingReviews: 0, lowStock: [], statusCounts: {}, payment: {}, totalOrders: 0, allTimeStatusCounts: {}, pendingRevenue: { count: 0, amount: 0 }, selectedStatusAmounts: {}, selectedDateTotal: { count: 0, amount: 0 }, totalOrderAmount: 0, averageOrderValue: 0, today: { count: 0, gross: 0 }, yesterday: { count: 0, gross: 0 }, pending: { count: 0, amount: 0 }, codOutstanding: { count: 0, amount: 0 }, selectedDate: "2026-12-16", selectedOrders: [], priorDayOrders: [], priorDayAmount: 0, selectedCheckouts: [], selectedStatusCounts: {}, yesterdayNonCancelled: 0, paidOrders: { count: 0, amount: 0 }, incompleteCheckout: { count: 0, amount: 0 }, alerts: { oldPending: [], deliveredUnpaid: [], confirmedUnsent: [] }, salesTrend: [] } });
    if (url.pathname === "/api/admin/orders") return route.fulfill({ json: { items: [], total: 0, statusCounts: {}, paidCount: 0, allCount: 0, todayCount: 0, hasMore: false } });
    if (url.pathname === "/api/admin/media") return route.fulfill({ json: { items: [], hasMore: false } });
    if (url.pathname === "/api/admin/reviews" || url.pathname === "/api/admin/categories" || url.pathname === "/api/admin/products" || url.pathname === "/api/admin/coupons" || url.pathname === "/api/admin/abandoned-checkouts") return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  await page.goto(`${baseUrl}/admin`, { waitUntil: "domcontentloaded" });
  await page.getByText("Store overview", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `${width}px ${staffType || role} horizontal overflow`);
  const labels = role === "ADMIN" ? ["Overview", "Orders", "Incomplete Checkouts", "Reviews", "Products", "Categories", "Media Library", "Coupons", "Homepage Settings", "Hero Banner", "Menu Builder", "Pixels & Chat", "Store Features", "Checkout Form", "Delivery", "Payments", "Storage", "Staff Team"] : staffType === "ORDER_MANAGER" ? ["Overview", "Orders", "Incomplete Checkouts", "Reviews", "Categories", "Delivery"] : ["Overview", "Reviews", "Products", "Categories", "Media Library", "Homepage Settings", "Hero Banner", "Menu Builder"];
  if (width >= 1024) {
    const nav = page.getByRole("navigation", { name: "Admin navigation" });
    for (const label of labels) {
      if (["Overview", "Orders", "Products", "Pixels & Chat", "Store Design", "Settings"].includes(label)) continue;
      const item = nav.getByRole("button", { name: label, exact: true });
      if (await item.count()) assert.ok(await item.isVisible(), `${label} visible in sidebar`);
    }
    const routeIds = { Overview: "overview", Orders: "orders", "Incomplete Checkouts": "orders", Reviews: "reviews", Products: "products", Categories: "categories", "Media Library": "media", Coupons: "coupons", "Homepage Settings": "home", "Hero Banner": "banner", "Menu Builder": "menu", "Pixels & Chat": "marketing", "Store Features": "features", "Checkout Form": "checkout", Delivery: "delivery", Payments: "payments", Storage: "storage", "Staff Team": "staff" };
    for (const label of labels) {
      const item = nav.getByRole("button", { name: label, exact: true });
      if (!(await item.count())) continue;
      await item.last().click();
      const url = new URL(page.url());
      assert.equal(url.searchParams.get("section"), routeIds[label], `${label} deep link`);
      if (label === "Incomplete Checkouts") assert.equal(url.searchParams.get("view"), "incomplete-checkouts");
      await page.waitForTimeout(150);
    }
    await nav.getByRole("button", { name: /Overview/ }).last().click();
    await nav.getByRole("button", { name: /Reviews/ }).last().click();
    await page.goBack();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("section") === "overview");
    await nav.getByRole("button", { name: /Orders/ }).first().click();
    assert.equal(await nav.getByRole("button", { name: /Orders/ }).first().getAttribute("aria-expanded"), "false");
    await nav.getByRole("button", { name: /Orders/ }).first().click();
  } else {
    const nav = page.getByRole("navigation", { name: "Mobile admin navigation" });
    assert.equal(await nav.locator("button").count(), 5, "five bottom navigation buttons");
    assert.equal(await page.locator("button.fixed", { hasText: "Create Order" }).count(), 0, "floating Create Order action remains removed for every role");
    await nav.getByRole("button", { name: "More" }).click();
    await page.getByRole("dialog", { name: "More" }).waitFor();
    const more = page.getByRole("dialog");
    assert.equal(await more.getByText("Marketing", { exact: true }).count() > 0, role === "ADMIN", "Marketing group access");
    assert.equal(await more.getByText("Settings", { exact: true }).count() > 0, role === "ADMIN" || staffType === "ORDER_MANAGER", "Settings group access");
    await page.keyboard.press("Escape");
    await more.waitFor({ state: "detached" });
  }
  await context.close();
  return { role: staffType || role, width, horizontalOverflow: false, mobileNavigation: width < 1024, visibleItems: labels.length };
}

try {
  const results = [];
  for (const width of [360, 768, 1280]) for (const [role, staffType] of [["ADMIN", null], ["STAFF", "ORDER_MANAGER"], ["STAFF", "PRODUCT_MANAGER"]]) results.push(await verifyRole(role, staffType, width));
  console.log(JSON.stringify({ passed: true, results }, null, 2));
} finally { await browser.close(); }
