// Seed / mutate / count helper for the EPIC Store browser checklist.
// Refuses anything except epic_test on port 3307.
// Usage: node scripts/seed-epic-test.mjs seed|mutate|counts
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const mode = process.argv[2];
if (!["seed", "mutate", "counts", "cleanup"].includes(mode)) { console.error("Usage: node scripts/seed-epic-test.mjs seed|mutate|counts|cleanup"); process.exit(2); }
const url = new URL(process.env.DATABASE_URL || "");
const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
if (database !== "epic_test" || url.port !== "3307") { console.error(`STOP: refusing database "${database}" port "${url.port}". Only epic_test on 3307.`); process.exit(2); }
const uploadsDir = process.env.UPLOADS_DIR || join(tmpdir(), "epic-browser-test", "uploads");
const { PrismaClient } = await import("@prisma/client");
const bcrypt = (await import("bcryptjs")).default;
const prisma = new PrismaClient();
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
async function counts(label) {
  const [categories, products, images, customers, orders] = await Promise.all([
    prisma.category.count(), prisma.product.count(), prisma.productImage.count(),
    prisma.user.count({ where: { role: "CUSTOMER" } }), prisma.order.count(),
  ]);
  console.log(`${label}: categories=${categories} products=${products} productImages=${images} customers=${customers} orders=${orders}`);
  const names = await prisma.product.findMany({ select: { name: true, slug: true }, orderBy: { slug: "asc" } });
  for (const p of names) console.log(`  product: ${p.name} (${p.slug})`);
}
try {
  if (mode === "seed") {
    await mkdir(join(uploadsDir, "products"), { recursive: true });
    const cats = [];
    for (const [name, slug] of [["Seed Panjabi", "seed-panjabi"], ["Seed Koti", "seed-koti"]]) {
      cats.push(await prisma.category.upsert({ where: { slug }, update: { name }, create: { name, slug } }));
    }
    const items = [
      ["Seed Product One", "seed-product-one", cats[0].id, "seed-one.png", "1199.00"],
      ["Seed Product Two", "seed-product-two", cats[0].id, "seed-two.png", "980.00"],
      ["Seed Product Three", "seed-product-three", cats[1].id, "seed-three.png", "850.00"],
    ];
    for (const [name, slug, categoryId, image, price] of items) {
      await writeFile(join(uploadsDir, "products", image), PNG);
      const product = await prisma.product.upsert({
        where: { slug },
        update: { name, categoryId, price, stock: 10, images: [`/uploads/products/${image}`] },
        create: { name, slug, categoryId, description: "seed product", price, stock: 10, images: [`/uploads/products/${image}`] },
      });
      const existing = await prisma.productImage.findFirst({ where: { productId: product.id, url: `/uploads/products/${image}` } });
      if (!existing) await prisma.productImage.create({ data: { productId: product.id, url: `/uploads/products/${image}`, isFeatured: true } });
    }
    const customers = [];
    for (const [name, email] of [["Seed Customer One", "seed-customer-one@example.test"], ["Seed Customer Two", "seed-customer-two@example.test"]]) {
      customers.push(await prisma.user.upsert({
        where: { email }, update: { name },
        create: { name, email, passwordHash: await bcrypt.hash("seed-customer-password", 10), role: "CUSTOMER", emailVerified: true },
      }));
    }
    for (const [i, customer] of customers.entries()) {
      const marker = `seed-order-${i + 1}`;
      const existing = await prisma.order.findFirst({ where: { checkoutSessionId: marker } });
      if (!existing) {
        await prisma.order.create({ data: {
          checkoutSessionId: marker, customerId: customer.id, customerName: customer.name,
          customerPhone: "01700000000", ipAddress: "127.0.0.1", paymentMethod: "COD",
          subtotal: "1199.00", shippingCharge: "60.00", totalAmount: "1259.00",
          shippingDetails: { district: "Dhaka" }, orderItems: [{ slug: "seed-product-one", qty: 1 }],
        } });
      }
    }
    await counts("SEEDED");
  } else if (mode === "mutate") {
    await prisma.product.update({ where: { slug: "seed-product-one" }, data: { name: "MUTATED Product One" } });
    await prisma.product.delete({ where: { slug: "seed-product-three" } }).catch(() => {});
    await rm(join(uploadsDir, "products", "seed-two.png"), { force: true });
    await counts("MUTATED");
  } else if (mode === "cleanup") {
    await prisma.order.deleteMany({ where: { checkoutSessionId: { in: ["seed-order-1", "seed-order-2"] } } });
    await prisma.mediaAsset.deleteMany({ where: { url: { contains: "seed-" } } });
    await prisma.product.deleteMany({ where: { slug: { in: ["seed-product-one", "seed-product-two", "seed-product-three"] } } });
    await prisma.category.deleteMany({ where: { slug: { in: ["seed-panjabi", "seed-koti"] } } });
    await prisma.user.deleteMany({ where: { email: { in: ["seed-customer-one@example.test", "seed-customer-two@example.test"] } } });
    for (const f of ["seed-one.png", "seed-two.png", "seed-three.png"]) await rm(join(uploadsDir, "products", f), { force: true });
    await counts("CLEANED");
  } else {
    await counts("COUNTS");
  }
} finally { await prisma.$disconnect(); }
