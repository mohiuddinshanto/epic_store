import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

assertDisposableTestDatabase();

const executablePath = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const baseUrl = process.env.BASE_URL || "http://localhost:3100";
const browser = await chromium.launch({ headless: true, executablePath, args: ["--no-sandbox"] });
const product = { id: "test-product-1", name: "Test Tee", slug: "test-tee", description: "A test product description", longDescription: "Full test details", categoryId: "cat-1", categoryLinks: [{ categoryId: "cat-1" }], category: { name: "Clothing" }, price: "100", salePrice: null, stock: 3, manageStock: true, sku: "TEST-1", productType: "SIMPLE", images: ["/uploads/test.webp"], imagesDetails: [], isActive: true, showOnHome: true, seoTitle: null, seoDescription: null, variations: [], attributes: [] };
const products = [product];
const creates = [];
const updates = [];

try {
  const context = await browser.newContext({ viewport: { width: 360, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === "/api/admin/config") return route.fulfill({ json: { storeName: "Test Store", featureFlags: {} } });
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: { user: { role: "ADMIN" } } });
    if (url.pathname === "/api/admin/products" && method === "GET") return route.fulfill({ json: { items: products, total: products.length, page: Number(url.searchParams.get("page") || 1), limit: 40, hasMore: false } });
    if (url.pathname === "/api/admin/products" && method === "POST") {
      const body = route.request().postDataJSON();
      const created = { id: `created-${creates.length + 1}`, category: { name: "Clothing" }, categoryLinks: [{ categoryId: "cat-1" }], imagesDetails: [], ...body };
      creates.push(created); products.push(created);
      return route.fulfill({ status: 201, json: created });
    }
    if (url.pathname === "/api/admin/categories") return route.fulfill({ json: [{ id: "cat-1", name: "Clothing", slug: "clothing", parentId: null }] });
    if (url.pathname === "/api/admin/products/test-product-1" && method === "PATCH") {
      const body = route.request().postDataJSON(); updates.push(body); Object.assign(product, body);
      return route.fulfill({ json: product });
    }
    if (url.pathname.startsWith("/api/admin/products/created-") && method === "PATCH") {
      const created = products.find((item) => item.id === url.pathname.split("/").at(-1)); const body = route.request().postDataJSON(); updates.push(body); Object.assign(created, body); return route.fulfill({ json: created });
    }
    if (url.pathname === "/api/admin/upload") return route.fulfill({ json: { url: "/uploads/test.webp" } });
    return route.fulfill({ json: {} });
  });
  await page.goto(`${baseUrl}/admin?section=products`, { waitUntil: "domcontentloaded" });
  await page.getByText("Test Tee", { exact: true }).first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360, "360px product list has no horizontal overflow");
  const card = page.getByRole("article").filter({ hasText: "Test Tee" });
  await card.getByLabel("Test Tee price").fill("125");
  await card.getByLabel("Test Tee stock").fill("7");
  await card.getByRole("button", { name: "Save quick edit" }).click();
  await page.getByText("Product updated").waitFor();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByLabel("Test Tee price").waitFor();
  assert.equal(await page.getByLabel("Test Tee price").inputValue(), "125", "quick edit persists after refresh");
  assert.equal(await page.getByLabel("Test Tee stock").inputValue(), "7", "stock quick edit persists after refresh");
  await page.getByRole("button", { name: "+ Add Product" }).click();
  await page.getByText("Step 1 of 5").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360, "360px product wizard has no horizontal overflow");
  await page.getByRole("textbox", { name: "Product Name", exact: true }).fill("Wizard Sample");
  await page.getByLabel("Regular Price (BDT)").fill("250");
  await page.getByRole("button", { name: "Categories" }).last().click();
  await page.getByRole("option", { name: "Clothing" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByText("Step 2 of 5").waitFor();
  await page.getByLabel("Take a product photo").setInputFiles({ name: "sample.jpg", mimeType: "image/jpeg", buffer: Buffer.from("test-image") });
  await page.getByText("1 image uploaded").waitFor();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByText("Step 3 of 5").waitFor();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByText("Step 5 of 5").waitFor();
  await page.getByRole("button", { name: /Advanced/ }).click();
  await page.getByLabel("Product SKU").fill("WIZARD-SKU");
  await page.getByRole("button", { name: "Review" }).click();
  await page.getByText("Final review").waitFor();
  await page.getByRole("button", { name: "Save as Draft" }).waitFor();
  await page.getByRole("button", { name: "Save as Draft" }).click();
  await page.getByText("Product saved as draft").waitFor();
  assert.equal(creates.length, 1, "draft create request was sent");
  assert.equal(creates[0].isActive, false, "draft is inactive");
  await page.getByRole("button", { name: "Edit", exact: true }).last().click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save Changes" }).click();
  await page.getByText("Product updated!").waitFor();
  assert.equal(updates.at(-1).isActive, true, "publish activates the draft");
  await page.getByRole("button", { name: "Duplicate", exact: true }).last().click();
  assert.match(await page.getByRole("textbox", { name: "Product Name", exact: true }).inputValue(), /Wizard Sample \(Copy\)/);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /Advanced/ }).click();
  assert.match(await page.getByLabel("Product SKU").inputValue(), /COPY/);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel" }).last().click();
  await page.getByRole("button", { name: "+ Add Product" }).click();
  await page.getByRole("textbox", { name: "Product Name", exact: true }).fill("Variable Sample");
  await page.getByLabel("Regular Price (BDT)").fill("500");
  await page.getByRole("button", { name: "Categories" }).last().click();
  await page.getByRole("option", { name: "Clothing" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Take a product photo").setInputFiles({ name: "variable.jpg", mimeType: "image/jpeg", buffer: Buffer.from("test-image") });
  await page.getByText("1 image uploaded").waitFor();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Variable Product" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Add Attribute" }).click();
  await page.getByPlaceholder("Attribute name (e.g. Color)").fill("Size");
  await page.getByRole("button", { name: "Add value" }).click();
  await page.getByPlaceholder("Value (e.g. Black)").fill("Medium");
  await page.getByRole("button", { name: "Generate Variations" }).click();
  await page.getByText(/1 variation .*edits below/).waitFor();
  assert.equal(await page.getByPlaceholder("Attribute name (e.g. Color)").inputValue(), "Size");
  assert.equal(await page.getByPlaceholder("Value (e.g. Black)").inputValue(), "Medium");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("[contenteditable='true']").first().fill("Variable product description with enough details.");
  await page.getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Publish Product" }).click();
  await page.getByText("Product published!").waitFor();
  assert.equal(creates.at(-1).productType, "VARIABLE", "variable product create request sent");
  assert.equal(creates.at(-1).variations.length, 1, `generated variation included in save payload: ${JSON.stringify(creates.at(-1))}`);
  await context.close();
  console.log(JSON.stringify({ passed: true, viewport: 360, quickEditPersists: true, simpleDraftAndPublish: true, duplicateCopiesFields: true, variableVariationGeneration: true, wizardSteps: [1, 2, 3, 4, 5, "review"], productCreates: creates.length }, null, 2));
} finally { await browser.close(); }
