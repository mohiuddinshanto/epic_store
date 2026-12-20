import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", args: ["--no-sandbox"] });
const names = ["Pending to call / confirm", "Confirmed, not sent", "Hold follow-up due", "Delivered, COD unpaid", "Pending over 2 days", "Incomplete checkouts today"];
const metrics = ["TODO_PENDING", "TODO_CONFIRMED", "TODO_HOLD", "TODO_COD", "TODO_OLD_PENDING", "TODO_INCOMPLETE"];
const fixtures = Object.fromEntries(metrics.map((metric, i) => [metric, { count: i + 1, amount: (i + 1) * 100 }]));
fixtures.TODO_INCOMPLETE = { count: 3, amount: 600 };
const people = [
  { sessionId: "c1", name: "Local phone", phone: "01712345678", address: "Dhaka", items: [{ name: "Shirt", qty: 1 }], total: "100", updatedAt: "2026-12-16T04:00:00.000Z" },
  { sessionId: "c2", name: "International phone", phone: "+8801812345678", address: "Chattogram", items: [{ name: "Shoes", qty: 2 }], total: "200", updatedAt: "2026-12-16T05:00:00.000Z" },
  { sessionId: "c3", name: "Spaced phone", phone: "018 1234 5678", address: "Sylhet", items: [{ name: "Bag", qty: 1 }], total: "300", updatedAt: "2026-12-16T06:00:00.000Z" },
];
const orderFor = (metric, n) => ({ id: `${metric}-${n}`, status: metric.replace("TODO_", ""), paymentStatus: "UNPAID", totalAmount: String(n * 100), createdAt: "2026-12-16T04:00:00.000Z", customerId: null, shippingDetails: { name: `Record ${n}`, phone: `0170000000${n}` }, orderItems: [] });
try {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const page = await context.newPage(); page.setDefaultTimeout(20000); page.setDefaultNavigationTimeout(60000);
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/admin/config") return route.fulfill({ json: { storeName: "Local test", featureFlags: {}, shippingConfig: {} } });
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: { user: { role: "ADMIN" } } });
    if (url.pathname === "/api/admin/dashboard") return route.fulfill({ json: { products: 0, recentOrders: [], customers: 0, pendingReviews: 0, lowStock: [], statusCounts: {}, payment: {}, totalOrders: 0, allTimeStatusCounts: {}, pendingRevenue: { count: 0, amount: 0 }, selectedStatusAmounts: {}, selectedDateTotal: { count: 0, amount: 0, average: 0 }, totalOrderAmount: 0, averageOrderValue: 0, today: { count: 0, gross: 0 }, yesterday: { count: 0, gross: 0 }, pending: { count: 0, amount: 0 }, codOutstanding: { count: 0, amount: 0 }, selectedDate: "2026-12-16", selectedOrders: [], priorDayOrders: [], priorDayAmount: 0, selectedCheckouts: [], selectedStatusCounts: {}, yesterdayNonCancelled: 0, paidOrders: { count: 0, amount: 0 }, todayTodo: Object.fromEntries(Object.entries(fixtures).map(([key, value]) => [key.slice(5).replace("TODO_", "").toLowerCase(), value])), allCancelled: { count: 0, amount: 0 }, incompleteCheckout: { count: 0, amount: 0 }, alerts: { oldPending: [], deliveredUnpaid: [], confirmedUnsent: [] }, salesTrend: [] } });
    if (url.pathname === "/api/admin/dashboard/list") {
      const metric = url.searchParams.get("metric");
      if (metric === "TODO_INCOMPLETE") return route.fulfill({ json: { ...fixtures[metric], checkouts: people } });
      const count = fixtures[metric]?.count ?? 0;
      const items = Array.from({ length: count }, (_, i) => orderFor(metric, i + 1));
      return route.fulfill({ json: { ...fixtures[metric], items } });
    }
    if (url.pathname === "/api/admin/push/key") return route.fulfill({ json: { key: null } });
    return route.fulfill({ json: {} });
  });
  await page.goto(`${process.env.BASE_URL || "http://localhost:3000"}/admin`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Today's To-do" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360, "page width must remain 360px");
  const todo = page.getByRole("heading", { name: "Today's To-do" }).locator("xpath=ancestor::section[1]");
  const cards = todo.locator("button");
  assert.equal(await cards.count(), 6);
  assert.equal(await cards.first().evaluate(el => getComputedStyle(el.parentElement).gridTemplateColumns.split(" ").length), 2, "todo cards should use two columns at 360px");
  assert.equal(await cards.evaluateAll(elements => elements.every(card => [...card.querySelectorAll("span, strong")].every(text => text.scrollWidth <= text.clientWidth + 1))), true, "card text should fit its bounds");
  for (let i = 0; i < metrics.length; i++) {
    const card = todo.getByRole("button", { name: new RegExp(`^${names[i]}`, "i") });
    await card.click();
    const dialog = page.getByRole("dialog"); await dialog.waitFor();
    const modalOverflow = await dialog.evaluate(el => { const box = el.getBoundingClientRect(); return {bounds: [box.left, box.right], elements: [...el.querySelectorAll("*")].filter(child => { const style = getComputedStyle(child); return child.getBoundingClientRect().width > 1 && child.getBoundingClientRect().height > 1 && style.visibility !== "hidden" && style.display !== "none" && child.scrollWidth > child.clientWidth + 1; }).map(child => ({tag: child.tagName, text: child.textContent?.trim().slice(0,50), client: child.clientWidth, scroll: child.scrollWidth, cls: child.className?.toString().slice(0,80)}))}; });
    assert.equal(modalOverflow.bounds[0] >= 0 && modalOverflow.bounds[1] <= 360 && modalOverflow.elements.length === 0, true, JSON.stringify(modalOverflow));
    assert.equal(await dialog.getByRole("heading").first().innerText(), names[i]);
    const summary = dialog.locator("span").filter({ hasText: /orders|checkouts/ }).last();
    await page.waitForFunction(({ count, kind }) => Array.from(document.querySelector("[role=dialog]")?.querySelectorAll("span") || []).some(span => new RegExp(`^${count} ${kind}`).test(span.textContent || "")), { count: fixtures[metrics[i]].count, kind: i === 5 ? "checkouts" : "orders" });
    const summaryText = await summary.innerText();
    assert.ok(summaryText.includes(`${fixtures[metrics[i]].count} ${i === 5 ? "checkouts" : "orders"}`));
    assert.ok(summaryText.includes(fixtures[metrics[i]].amount.toLocaleString("en-BD")), `amount mismatch: ${summaryText}`);
    if (i === 5) {
      for (const person of people) {
        const row = dialog.getByText(person.name, { exact: true }).locator("xpath=ancestor::div[contains(@class,'grid')][1]");
        assert.equal(await row.locator('a').filter({ hasText: "Call" }).getAttribute("href"), `tel:${person.phone}`);
        const wa = person.phone.replace(/\D/g, "").replace(/^0/, "880").replace(/^\+?880/, "880");
        assert.equal(await row.locator('a').filter({ hasText: "WhatsApp" }).getAttribute("href"), `https://wa.me/${wa}`);
      }
      assert.equal(await dialog.locator('a[href^="tel:"]').count(), 3);
      assert.equal(await dialog.locator('a[href^="https://wa.me/"]').count(), 3);
    } else {
      await dialog.getByText("Record 1", { exact: true }).first().waitFor();
      await dialog.getByText("Record " + fixtures[metrics[i]].count, { exact: true }).first().waitFor();
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360, "modal must not cause horizontal scrolling");
    await page.getByRole("button", { name: "Close order list" }).click(); await dialog.waitFor({ state: "detached" });
    await card.click(); await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape"); await page.getByRole("dialog").waitFor({ state: "detached" });
  }
  await page.getByRole("button", { name: new RegExp(`^${names[5]}`, "i") }).click();
  const modal = page.getByRole("dialog"); await modal.waitFor();
  for (const link of await modal.locator("a").all()) {
    const box = await link.boundingBox(); assert.ok(box.height >= 44, "checkout action target should be at least 44px tall");
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
  console.log(JSON.stringify({ status: "PASS", viewport: 360, cardsTested: metrics.length, modalsOpenedAndReopened: true, checkoutCustomers: people.length, callAndWhatsAppLinks: "verified" }, null, 2));
  await context.close();
} finally { await browser.close(); }
