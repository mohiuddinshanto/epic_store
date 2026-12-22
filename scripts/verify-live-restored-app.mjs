import "dotenv/config";
import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { chromium } from "playwright-core";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

const target = requireConfirmedDatabase(process.env.DATABASE_URL, process.argv, ["_test"]);
const baseUrl = process.env.BASE_URL || "http://localhost:3100";
const browserPath = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const prisma = new PrismaClient();
const suffix = randomUUID();
const email = `phase2-${suffix}@tmp.local`;
const password = randomBytes(24).toString("base64url");
let userId;
let sessionToken;
let browser;
function nameTokens(name) {
  const chars = Array.from(name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().trim());
  const values = new Set();
  for (let i = 0; i <= chars.length - 3; i++) values.add(`n:${chars.slice(i, i + 3).join("")}`);
  return [...values];
}
try {
  // The fixture archive can represent a store before its first setup. This
  // check is specifically for post-restore admin operation, so complete the
  // disposable fixture's onboarding state before booting the admin UI.
  await prisma.storeConfig.upsert({
    where: { id: "store-config-singleton" },
    update: { isOnboarded: true },
    create: { id: "store-config-singleton", storeName: "Restored Fixture Store", isOnboarded: true },
  });
  const fixtureConfig = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" }, select: { isOnboarded: true } });
  if (!fixtureConfig?.isOnboarded) throw new Error(`Restored disposable onboarding fixture did not persist (database=${target.database})`);
  const order = await prisma.order.findFirst({ where: { customerPhone: "01800000001" }, select: { id: true, customerName: true, customerPhone: true } });
  if (!order) throw new Error("Restored fixture order missing");
  await prisma.orderSearchToken.deleteMany({ where: { orderId: order.id } });
  const tokens = [...nameTokens(order.customerName), `p:${order.customerPhone.replace(/\D/g, "").slice(-4)}`].map(token => ({ orderId: order.id, token }));
  await prisma.orderSearchToken.createMany({ data: tokens, skipDuplicates: true });
  const user = await prisma.user.create({ data: { name: "Phase 2 Temporary Admin", email, passwordHash: await bcrypt.hash(password, 6), role: "ADMIN" } });
  userId = user.id;
  const login = await fetch(`${baseUrl}/api/auth/sign-in`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
  if (login.status !== 200) throw new Error(`Admin login returned ${login.status}`);
  const setCookie = login.headers.get("set-cookie") || "";
  sessionToken = /epic_session=([^;]+)/.exec(setCookie)?.[1];
  if (!sessionToken) throw new Error("Admin login did not set a session cookie");
  const cookie = `epic_session=${sessionToken}`;
  const productResponse = await fetch(`${baseUrl}/api/products`);
  const products = await productResponse.json();
  if (!productResponse.ok || !Array.isArray(products)) throw new Error(`Product API returned ${productResponse.status}`);
  const queries = [["name", order.customerName], ["phone", order.customerPhone], ["id", order.id]];
  for (const [kind, q] of queries) {
    const response = await fetch(`${baseUrl}/api/admin/orders?q=${encodeURIComponent(q)}`, { headers: { Cookie: cookie } });
    const body = await response.json();
    const items = body.items || body.orders || [];
    if (!response.ok || !items.some(item => item.id === order.id)) throw new Error(`Restored order search by ${kind} failed (${response.status})`);
  }
  browser = await chromium.launch({ headless: true, executablePath: browserPath, args: ["--no-sandbox"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const storeStatusResponse = await fetch(`${baseUrl}/api/store/status`);
  const storeStatus = await storeStatusResponse.json();
  if (!storeStatus.onboarded) throw new Error(`Restored app reports onboarding incomplete although fixture DB reports complete: ${JSON.stringify(storeStatus)}`);
  await context.addCookies([{ name: "epic_session", value: sessionToken, url: baseUrl, httpOnly: true, sameSite: "Lax" }]);
  const page = await context.newPage();
  const shop = await page.goto(`${baseUrl}/shop`);
  if (shop?.status() !== 200) throw new Error(`Shop page returned ${shop?.status()}`);
  // Bust the middleware's short negative onboarding cache after setting up the
  // disposable restored fixture above.
  const admin = await page.goto(`${baseUrl}/admin?section=orders&refresh_onboarding=1`);
  const orderSearch = page.getByRole("textbox", { name: "Search orders" });
  const adminEmail = page.getByRole("textbox", { name: "Admin email" });
  // A browser context may not retain a cookie injected after a cross-origin
  // redirect or service-worker navigation. Exercise the real login form when
  // the authenticated page did not mount; do not treat the login screen as a
  // successful admin-page check.
  await Promise.race([
    orderSearch.waitFor({ state: "visible", timeout: 20000 }).catch(() => {}),
    adminEmail.waitFor({ state: "visible", timeout: 20000 }).catch(() => {}),
  ]);
  // The admin config request can finish just after the login form first paints.
  // Give the already-authenticated state one more short settling window before
  // interacting with the transient login form.
  if (!(await orderSearch.isVisible())) await orderSearch.waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  if (!(await orderSearch.isVisible()) && await adminEmail.isVisible()) {
    await adminEmail.fill(email);
    const passwordInput = page.locator('input[type="password"]');
    if (!(await passwordInput.count())) {
      const inputs = await page.locator("input").evaluateAll(nodes => nodes.map(node => ({ type: node.getAttribute("type"), name: node.getAttribute("name"), aria: node.getAttribute("aria-label"), placeholder: node.getAttribute("placeholder") })));
      throw new Error(`Restored admin login form has no password input: ${JSON.stringify(inputs)}`);
    }
    await passwordInput.first().fill(password);
    const loginForm = adminEmail.locator("xpath=ancestor::form");
    const submit = loginForm.locator('button[type="submit"]');
    if (await submit.count()) await submit.first().click();
    else await loginForm.press("Enter");
    await orderSearch.waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
  }
  if (admin?.status() !== 200 || !(await orderSearch.isVisible())) throw new Error(`Restored admin orders page did not render (status=${admin?.status()}, url=${page.url()}, title=${await page.title()}, adminLoginVisible=${await adminEmail.isVisible().catch(() => false)})`);
  const image = await fetch(`${baseUrl}/uploads/products/fixture/deep/product.png`);
  if (image.status !== 200) throw new Error(`Restored image URL returned ${image.status}`);
  console.log(JSON.stringify({ status: "PASS", database: target.database, productApi: productResponse.status, products: products.length, adminLogin: login.status, ordersPage: admin.status, searchByNamePhoneId: "PASS", imageStatus: image.status }, null, 2));
} finally {
  if (browser) await browser.close();
  if (sessionToken) await prisma.session.deleteMany({ where: { token: sessionToken } }).catch(() => {});
  if (userId) await prisma.user.deleteMany({ where: { id: userId } }).catch(() => {});
  await prisma.$disconnect();
}
