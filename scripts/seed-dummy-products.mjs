// Seed dummy categories/products into the LOCAL test database only.
// Guard: refuses unless DATABASE_URL points to epic_test on port 3307.
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

const url = process.env.DATABASE_URL || "";
if (!url.includes(":3307/epic_test")) {
  console.error("Refusing: DATABASE_URL must be mysql://root@127.0.0.1:3307/epic_test");
  process.exit(1);
}

const seed = JSON.parse(readFileSync(new URL("../prisma/storefront-seed.json", import.meta.url), "utf8"));
const prisma = new PrismaClient();

try {
  const catBySlug = new Map();
  for (const c of seed.categories) {
    const cat = await prisma.category.upsert({
      where: { slug: c.slug },
      update: { name: c.name, image: c.image ?? null },
      create: { name: c.name, slug: c.slug, image: c.image ?? null, attributeSchema: c.attributeSchema ?? undefined },
    });
    catBySlug.set(c.slug, cat.id);
  }
  console.log(`categories: ${catBySlug.size}`);

  let created = 0, skipped = 0;
  for (const p of seed.products) {
    const existing = await prisma.product.findUnique({ where: { slug: p.slug } });
    if (existing) { skipped++; continue; }
    const product = await prisma.product.create({
      data: {
        categoryId: catBySlug.get(p.categorySlug),
        name: p.name, slug: p.slug,
        description: p.description || p.name,
        longDescription: p.longDescription ?? null,
        price: p.price, salePrice: p.salePrice ?? null,
        stock: Number(p.stock) || 0,
        sku: p.sku ?? null,
        productType: p.productType || "SIMPLE",
        images: p.images ?? [],
        isPerishable: Boolean(p.isPerishable),
        isActive: p.isActive !== false,
        showOnHome: p.showOnHome !== false,
        seoTitle: p.seoTitle ?? null, seoDescription: p.seoDescription ?? null,
      },
    });
    for (const [i, img] of (p.imagesDetails || []).entries()) {
      await prisma.productImage.create({ data: { productId: product.id, url: img.url, altText: img.altText ?? null, title: img.title ?? null, sortOrder: img.sortOrder ?? i, isFeatured: Boolean(img.isFeatured) } });
    }
    const attrByName = new Map();
    for (const a of p.attributes || []) {
      const attr = await prisma.productAttribute.create({ data: { productId: product.id, name: a.name } });
      const valByValue = new Map();
      for (const v of a.values || []) {
        const val = await prisma.attributeValue.create({ data: { attributeId: attr.id, value: v.value, colorSwatch: v.colorSwatch ?? null, image: v.image ?? null } });
        valByValue.set(v.value, val.id);
      }
      attrByName.set(a.name, { id: attr.id, values: valByValue });
    }
    for (const v of p.variations || []) {
      const variation = await prisma.productVariation.create({
        data: { productId: product.id, name: v.name, sku: v.sku ?? null, price: v.price, salePrice: v.salePrice ?? null, stock: Number(v.stock) || 0, manageStock: v.manageStock !== false, image: v.image ?? null, status: v.status || "active" },
      });
      for (const va of v.attributes || []) {
        const attr = attrByName.get(va.attribute);
        const valueId = attr?.values.get(va.value);
        if (attr && valueId) await prisma.variationAttribute.create({ data: { variationId: variation.id, attributeId: attr.id, valueId } });
      }
    }
    created++;
    console.log(`product: ${p.name}`);
  }
  console.log(`DONE created=${created} skipped(existing)=${skipped}`);
} finally {
  await prisma.$disconnect();
}
