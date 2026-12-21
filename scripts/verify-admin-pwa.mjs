import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

assertDisposableTestDatabase();

const origin = process.env.BASE_URL || "http://localhost:3000";
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", args: ["--no-sandbox"] });
try {
  const context = await browser.newContext({ viewport: { width: 360, height: 844 } });
  await context.grantPermissions(["notifications"], { origin });
  await context.addInitScript(() => {
    let saved = null;
    Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", { configurable: true, get() { return {
      getSubscription: async () => saved,
      subscribe: async () => (saved = { endpoint: "https://push.example.test/subscription", toJSON: () => ({ endpoint: saved.endpoint, keys: { p256dh: "mock-p256dh", auth: "mock-auth" } }), unsubscribe: async () => (saved = null) }),
    }; } });
  });
  const page = await context.newPage(); page.setDefaultTimeout(20000); page.setDefaultNavigationTimeout(60000);
  const calls = { subscribed: 0, unsubscribed: 0, test: 0 };
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/admin/config") return route.fulfill({ json: { storeName: "Local PWA test", featureFlags: {}, shippingConfig: {} } });
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: { user: { role: "ADMIN" } } });
    if (url.pathname === "/api/admin/dashboard") {
      await new Promise((resolve) => setTimeout(resolve, 900));
      return route.fulfill({ json: { products: 0, recentOrders: [], customers: 0, pendingReviews: 0, lowStock: [], statusCounts: {}, payment: {}, totalOrders: 0, allTimeStatusCounts: {}, pendingRevenue: { count: 0, amount: 0 }, selectedStatusAmounts: {}, selectedDateTotal: { count: 0, amount: 0, average: 0 }, totalOrderAmount: 0, averageOrderValue: 0, today: { count: 0, gross: 0 }, yesterday: { count: 0, gross: 0 }, pending: { count: 0, amount: 0 }, codOutstanding: { count: 0, amount: 0 }, selectedDate: "2026-12-16", selectedOrders: [], priorDayOrders: [], priorDayAmount: 0, selectedCheckouts: [], selectedStatusCounts: {}, yesterdayNonCancelled: 0, paidOrders: { count: 0, amount: 0 }, todayTodo: {}, alerts: { oldPending: [], deliveredUnpaid: [], confirmedUnsent: [] }, salesTrend: [] } });
    }
    if (url.pathname === "/api/admin/push/key") return route.fulfill({ json: { enabled: true, publicKey: "AQ" } });
    if (url.pathname === "/api/admin/push/status") return route.fulfill({ json: { enabled: true, subscribed: calls.subscribed > calls.unsubscribed } });
    if (url.pathname === "/api/admin/push/subscribe" && route.request().method() === "POST") { calls.subscribed++; return route.fulfill({ json: { ok: true } }); }
    if (url.pathname === "/api/admin/push/subscribe" && route.request().method() === "DELETE") { calls.unsubscribed++; return route.fulfill({ json: { ok: true } }); }
    if (url.pathname === "/api/admin/push/test" && route.request().method() === "POST") { calls.test++; return route.fulfill({ json: { ok: true, sent: 1 } }); }
    return route.fulfill({ json: {} });
  });
  await page.goto(`${origin}/admin?section=features`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Admin notifications" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360, "settings must fit a 360px viewport");
  const manifestResponse = await page.request.get(`${origin}/manifest.webmanifest`); assert.equal(manifestResponse.status(), 200);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.name, "YesFashion Admin"); assert.equal(manifest.display, "standalone"); assert.match(manifest.start_url, /^\/admin/); assert.equal(manifest.scope, "/admin");
  for (const icon of manifest.icons.filter((item) => item.sizes === "192x192" || item.sizes === "512x512")) assert.equal((await page.request.get(`${origin}${icon.src}`)).status(), 200);
  const swText = await (await page.request.get(`${origin}/sw.js`)).text();
  assert.equal(/addEventListener\(["']fetch/.test(swText), false, "worker must not intercept or cache requests");
  const registration = await page.evaluate(async () => { const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/admin", updateViaCache: "none" }); await navigator.serviceWorker.ready; return { scope: reg.scope, controlled: !!navigator.serviceWorker.controller }; });
  assert.equal(new URL(registration.scope).pathname, "/admin");
  await page.getByRole("button", { name: "Enable notifications" }).click();
  await page.getByRole("button", { name: "Test notification" }).waitFor();
  assert.equal(calls.subscribed, 1);
  await page.getByRole("button", { name: "Test notification" }).click();
  await page.getByText("Test notification sent. Check this device.").waitFor(); assert.equal(calls.test, 1);
  await page.getByText("Test notification sent. Check this device.").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Turn notifications off" }).click();
  await page.getByRole("button", { name: "Enable notifications" }).waitFor(); assert.equal(calls.unsubscribed, 1);
  await page.getByRole("button", { name: "Install app" }).click();
  await page.getByText(/use your browser menu and choose Install app or Add to Home Screen/i).waitFor();
  await context.setOffline(true);
  await page.getByRole("status").filter({ hasText: "You are offline" }).waitFor();
  await page.getByRole("button", { name: "Retry connection" }).waitFor();
  await context.setOffline(false);
  await page.getByRole("status").filter({ hasText: "You are offline" }).waitFor({ state: "detached" });
  await page.goto(`${origin}/admin?section=overview`, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Loading Today's Work").waitFor();
  await page.getByRole("heading", { name: "Today's Work" }).waitFor();
  await page.evaluate(() => navigator.serviceWorker.getRegistration("/admin").then((reg) => reg?.unregister()));
  await context.close();

  const loggedOut = await browser.newContext();
  for (const path of ["/api/admin/config", "/api/admin/dashboard", "/api/admin/push/key", "/api/admin/push/status"]) {
    const response = await loggedOut.request.get(`${origin}${path}`);
    assert.ok([401, 403].includes(response.status()), `${path} must reject logged-out access, got ${response.status()}`);
  }
  await loggedOut.close();
  console.log(JSON.stringify({ status: "PASS", manifest: true, installAffordance: true, adminScopedPushOnlyServiceWorker: true, mockSubscribeTestUnsubscribe: true, offlineBannerAndRetry: true, slowNetworkSkeleton: true, loggedOutAdminEndpoints: "401/403" }, null, 2));
} finally { await browser.close(); }
